/**
 * A supervised standalone server's generations: which build boots and how a cutover it asked for is
 * settled.
 */
import type { ChildProcess } from 'node:child_process'
import { spawnProcess } from '@manta/process-host'
import type { ProcessSpec } from '@manta/process-host/process-spec'
import {
  createLocalMantadHostTransport,
  getRemoteHostPlatform
} from '../../../../main/managed-server/mantad-serve-update-runtime'
import type { MantadBunFailure } from '../../../../shared/remote-runtime/mantad-distribution/mantad-runtime-fallback'
import { redactingSpawn, shouldRedactSupervisedStdout } from '../startup/serve-pairing-redaction'
import { serveSignalExitError } from '../startup/serve-signal-exit-diagnostic'
import { supervisedStopSignal } from '../supervision/serve-supervised-stop'
import { standbyDelayMs } from '../supervision/serve-supervisor-brake'
import { executeSupervisedMantadCutover } from './serve-mantad-activation'
import type { RunningMantadCandidate } from './serve-mantad-cutover-result'
import { stopServeChildAndWait } from './serve-mantad-candidate-launch'
import { trackSupervisedBunFailures } from './serve-mantad-bun-failures'
import { bunServerFailure, watchBunServerAnswers } from './serve-mantad-bun-watch'
import type { ServeChildExit } from './serve-mantad-pending-intent'
import { reexecSupervisorIntoSlot } from './serve-mantad-slot-reexec'
import type {
  ResolvedActiveMantadSlot,
  SupervisedMantadBootBlocked
} from './serve-mantad-slot-resolution'
import { selectSupervisedMantadBoot } from './serve-mantad-slot-selection'
import { readSupervisedMantadBase } from './serve-mantad-supervised-base'
import { superviseForegroundServe } from './serve-update-supervisor'

export type SupervisedMantadOutcome =
  /** The exit is an ordinary one for the service loop to judge. */
  | 'none'
  | 'stop'
  /** Start the next generation now, without counting a failure. */
  | 'again'
  | 'activated'

export type SupervisedMantadUpdate = {
  /** Runs one server generation to its exit and settles the cutover it asked for, if any. */
  runGeneration: (appImageRelaunchTarget: string | null) => Promise<number>
  /** What the last generation's exit means; read once per run. */
  takeOutcome: () => SupervisedMantadOutcome
  /** Stops and waits for a committed server no generation has taken over yet, so a stop leaves none behind. */
  close: () => Promise<void>
}

type CutoverOptions = Parameters<typeof executeSupervisedMantadCutover>[0]

export function createSupervisedMantadUpdate(
  options: Omit<CutoverOptions, 'exit' | 'log'> & {
    /** Starts the selected slot, or the base build for null, owned over IPC; `onChild` sees the process it spawned. */
    serve: (
      slot: ResolvedActiveMantadSlot | null,
      onChild: (child: ChildProcess) => void,
      appImageRelaunchTarget: string | null
    ) => Promise<number>
    log?: (line: string) => void
    random?: () => number
    selectBoot?: typeof selectSupervisedMantadBoot
    reexec?: typeof reexecSupervisorIntoSlot
    cutover?: typeof executeSupervisedMantadCutover
  }
): SupervisedMantadUpdate {
  const { appRoot, userDataPath, conn, host } = options
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`))
  const random = options.random ?? Math.random
  const stopped = (): boolean => supervisedStopSignal().aborted
  let outcome: SupervisedMantadOutcome = 'none'
  let adopt: RunningMantadCandidate | null = null
  let blockedAttempt = 0
  const bunFailures = trackSupervisedBunFailures({ userDataPath, conn, host, log })

  const pause = (ms: number, until: AbortSignal): Promise<void> =>
    new Promise((resolvePause) => {
      const done = (): void => {
        clearTimeout(timer)
        until.removeEventListener('abort', done)
        resolvePause()
      }
      const timer = setTimeout(done, ms)
      until.addEventListener('abort', done, { once: true })
      if (until.aborted) {
        done()
      }
    })

  /** Runs after every exit, even a signal or a stop, so a refusal can clear any pending request on the record instead of leaving it. */
  const settle = async (exit: ServeChildExit): Promise<void> => {
    const result = await (options.cutover ?? executeSupervisedMantadCutover)({
      ...options,
      exit,
      log
    })
    switch (result.kind) {
      case 'none':
        return
      case 'activated':
        adopt = result.running
        outcome = 'activated'
        return
      case 'rolled-back':
        if (
          result.rejected &&
          !stopped() &&
          (await bunFailures.requestNodeCandidate(result.rejected))
        ) {
          return settle(exit)
        }
        outcome = 'again'
        return
      case 'interrupted':
        outcome = 'stop'
        return
      case 'fenced':
        log(`[serve] Stopping supervision: ${result.reason}`)
        outcome = 'stop'
        return
      case 'unresolved':
        log(`[serve] ${result.reason}`)
        outcome = 'again'
    }
  }

  const blocked = async (boot: SupervisedMantadBootBlocked): Promise<number> => {
    log(`[serve] ${boot.diagnostic}`)
    if (!boot.retry) {
      outcome = 'stop'
      return 0
    }
    const delayMs = standbyDelayMs(blockedAttempt++, random)
    log(`[serve] Checking the server's activation state again in ${Math.round(delayMs / 1000)}s.`)
    await pause(delayMs, supervisedStopSignal())
    outcome = 'again'
    return 0
  }

  const runGeneration = async (appImageRelaunchTarget: string | null): Promise<number> => {
    outcome = 'none'
    const exit: ServeChildExit = { pid: null, code: null, signal: null }
    const adopted = adopt
    adopt = null
    let bun: { version: string; startedAt: number } | null = null
    let silence: string | null = null
    let endWatch = (): void => {}
    const watch = (child: ChildProcess): void => {
      exit.pid = child.pid ?? null
      child.once('exit', (code, signal) => Object.assign(exit, { code, signal }))
      if (bun) {
        endWatch = watchBunServerAnswers({
          child,
          userDataPath,
          onSilent: (reason) => {
            silence = reason
            void stopServeChildAndWait(child)
          }
        })
      }
    }
    /** Runs after settling: an exit that asked for an update is not a crash. */
    const leaveFailedBun = async (): Promise<void> => {
      endWatch()
      if (!bun || outcome !== 'none' || stopped()) {
        return
      }
      const failure: MantadBunFailure | null = silence
        ? { kind: 'conclusive', reason: silence }
        : bunServerFailure(exit, Date.now() - bun.startedAt)
      if (failure && (await bunFailures.note(bun.version, failure))?.leavesBun) {
        outcome = 'again'
      }
    }
    let code: number
    try {
      if (adopted) {
        bun = adopted.isBun ? { version: adopted.version, startedAt: adopted.startedAt } : null
        code = await superviseAdopted(adopted, options.spawnChild, watch, exit)
      } else {
        const boot = await (options.selectBoot ?? selectSupervisedMantadBoot)({
          appRoot,
          userDataPath,
          conn,
          host,
          log,
          unsavedVerdict: bunFailures.unsavedVerdict()
        })
        if (stopped()) {
          return 0
        }
        if (boot.kind === 'blocked') {
          return await blocked(boot)
        }
        let slot: ResolvedActiveMantadSlot | null = null
        if (boot.kind === 'active') {
          const moved = (options.reexec ?? reexecSupervisorIntoSlot)({
            slot: boot.supervisor ?? boot.slot,
            baseAppRoot: appRoot
          })
          if (moved.kind === 'blocked') {
            return await blocked(moved)
          }
          if (moved.kind === 'reexeced') {
            outcome = 'stop'
            return 0
          }
          slot = boot.slot
        }
        blockedAttempt = 0
        bun =
          boot.kind === 'active' && boot.supervisor
            ? { version: boot.slot.version, startedAt: Date.now() }
            : null
        code = await options.serve(slot, watch, appImageRelaunchTarget)
      }
    } catch (error) {
      // A server ended by a signal may still have left a request that must be refused on the record.
      await settle(exit)
      await leaveFailedBun()
      if (outcome === 'none') {
        throw error
      }
      return 0
    }
    await settle(exit)
    await leaveFailedBun()
    return code
  }

  return {
    runGeneration,
    takeOutcome: () => {
      const taken = outcome
      outcome = 'none'
      return taken
    },
    close: async () => {
      const running = adopt
      adopt = null
      if (running) {
        running.handoff.release()
        await stopServeChildAndWait(running.child)
      }
    }
  }
}

/** A committed candidate is already serving: ordinary supervision attaches to it instead of spawning. */
async function superviseAdopted(
  running: RunningMantadCandidate,
  spawnChild: (spec: ProcessSpec) => ChildProcess,
  watch: (child: ChildProcess) => void,
  exit: ServeChildExit
): Promise<number> {
  const { spec, child, handoff } = running
  const ended = handoff.observedExit()
  if (ended) {
    handoff.release()
    Object.assign(exit, { pid: child.pid ?? null, ...ended })
    if (ended.code === null) {
      throw serveSignalExitError(ended.signal)
    }
    return ended.code
  }
  watch(child)
  const supervised = superviseForegroundServe({
    spec,
    spawnChild,
    child,
    handoffPath: null,
    expectedHandoff: null
  })
  handoff.release()
  return supervised
}

/** Composes the update controller for a Linux server tarball or desktop package; returns null for every other install. */
export async function createSupervisedMantadUpdateForLaunch(
  options: Omit<CutoverOptions, 'exit' | 'log' | 'conn' | 'host' | 'spawnChild'> & {
    arch: 'x64' | 'arm64'
    serve: (
      slot: ResolvedActiveMantadSlot | null,
      onChild: (child: ChildProcess) => void,
      appImageRelaunchTarget: string | null
    ) => Promise<number>
  }
): Promise<SupervisedMantadUpdate | null> {
  // Unreadable means a package mid-install: each generation waits for it instead of skipping the slot.
  const base = await readSupervisedMantadBase(options.appRoot, options.userDataPath).catch(
    () => 'package' as const
  )
  if (!base) {
    return null
  }
  const spawnChild = shouldRedactSupervisedStdout(true)
    ? redactingSpawn(spawnProcess)
    : spawnProcess
  return createSupervisedMantadUpdate({
    ...options,
    conn: createLocalMantadHostTransport(),
    host: getRemoteHostPlatform(`linux-${options.arch}`),
    spawnChild,
    // A package's supervisor stays put: apt cannot swap its copy, and an AppImage's mount must stay open.
    ...(base === 'package' || base.kind === 'package'
      ? { reexec: () => ({ kind: 'in-slot' as const }) }
      : {})
  })
}
