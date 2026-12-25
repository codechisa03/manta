// Mantad exit does not prove terminal exit: the terminal daemon can outlive the server.
import {
  endMantadLaunchBlockStreaksOn,
  type MantadLaunchBlockedError
} from '../activation/mantad-launch-blocked'
import { MANTAD_FENCE_OWNER_FILENAME } from '../activation/mantad-activation-fence-scope'
import type { ServeReadiness } from '../../server/serve-readiness'
import { readMantadActivationRecord } from '../activation/mantad-activation-record-store'
import { randomUUID } from 'node:crypto'
import {
  mantadActivationFenceExists,
  releaseMantadActivationFence,
  withMantadActivationLock
} from '../activation/mantad-activation-lock'
import { mantadLivenessProvenExited } from '../install/mantad-remote-launch'
import { readBoundedMantadRemoteRecord } from '../install/mantad-remote-record-file'
import { mantadActivationFenceLockDir } from '../activation/mantad-activation-transaction'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'

import { readMantadActivationTransaction } from '../activation/mantad-activation-transaction-store'
import {
  MANTAD_RECOVERY_UNVERIFIABLE_CODE,
  recoverInterruptedMantadActivation
} from '../activation/mantad-activation-recovery'
import {
  ensureMantadSlotServing,
  mantadSlotDir,
  resolveMantadSlotIdentity,
  slotLiveness,
  type MantadSlotOptions
} from '../activation/mantad-recovery-slot'

type MantadManagedWake =
  | { outcome: 'serving' | 'not-activated' | 'unverifiable' }
  /** A recovery launch that failed is still a failed run. */
  | { outcome: 'fenced'; launchFailure?: Error }
  | { outcome: 'started'; readiness: ServeReadiness }
  | {
      outcome: 'recovery-refused'
      reason: string
      launchFailure?: Error
      launchBlocked?: MantadLaunchBlockedError
    }

/** Proven stopped, but the caller's gate refused a new launch; only gated wakes can see it. */
type MantadManagedGatedWake = MantadManagedWake | { outcome: 'launch-refused' }

/** Start only proven-stopped active slots; leave live or unverifiable processes alone. */
export function wakeStoppedManagedMantad(
  options: MantadSlotOptions,
  onStarting?: () => void
): Promise<MantadManagedWake>
/** `mayLaunch` is checked under the fence, at the launch decision itself. */
export function wakeStoppedManagedMantad(
  options: MantadSlotOptions,
  onStarting: (() => void) | undefined,
  mayLaunch: () => boolean
): Promise<MantadManagedGatedWake>
export function wakeStoppedManagedMantad(
  options: MantadSlotOptions,
  onStarting: () => void = () => {},
  mayLaunch: () => boolean = () => true
): Promise<MantadManagedGatedWake> {
  return serializedWake(options, (host) => wakeAfterPrior(options, host, onStarting, mayLaunch))
}

/**
 * WSL's same-version connect: one fence both confirms `expectActive` is still the active slot
 * and starts it if proven stopped. 'replan' means another version is active now; 'fenced' that
 * the fence was busy. Either way the caller takes the full deploy and wake.
 */
export function wakeExpectedMantadUnderOneFence(
  options: MantadSlotOptions,
  expectActive: string
): Promise<MantadManagedWake | { outcome: 'replan' }> {
  return serializedWake(options, async (host) => {
    // An earlier wake's dropped fence is reclaimed only by the full wake, which knows its token.
    if (interruptedWakes.has(host)) {
      return { outcome: 'fenced' }
    }
    return underReclaimableFence(
      options,
      host,
      async (): Promise<MantadManagedWake | { outcome: 'replan' }> => {
        if ((await readMantadActivationRecord(options)).active !== expectActive) {
          return { outcome: 'replan' }
        }
        const liveness = await slotLiveness(options, mantadSlotDir(options, expectActive))
        if (!mantadLivenessProvenExited(liveness)) {
          return { outcome: liveness === 'LIVE' ? 'serving' : 'unverifiable' }
        }
        const identity = await resolveMantadSlotIdentity(options, expectActive)
        return { outcome: 'started', readiness: await ensureMantadSlotServing(options, identity) }
      },
      (): MantadManagedWake => ({ outcome: 'fenced' })
    )
  })
}

/** Host-state work between wakes. A dropped link leaves its fence behind, so the next run or wake can reclaim it. */
export function withReclaimableMantadFence<T>(
  options: MantadSlotOptions,
  run: () => Promise<T>,
  held: () => T
): Promise<T> {
  return serializedWake(options, async (host) => {
    if (interruptedWakes.has(host) && (await interruptedRunSettled(options))) {
      await releaseOwnInterruptedWakeFence(options, host)
    }
    // Still ours but unresolved: a new token here would lose the only claim to that fence.
    if (interruptedWakes.has(host)) {
      return held()
    }
    return underReclaimableFence(options, host, run, held)
  })
}

async function underReclaimableFence<T>(
  options: MantadSlotOptions,
  host: string,
  run: () => Promise<T>,
  held: () => T
): Promise<T> {
  // Record ownership before acquisition: dropped replies can leave fences only this token can reclaim.
  const token = randomUUID()
  interruptedWakes.set(host, token)
  const result = await withMantadActivationLock(options, run, held, token)
  if (interruptedWakes.get(host) === token) {
    interruptedWakes.delete(host)
  }
  return result
}

/** An unverifiable slot may still be mid-launch under the dropped fence. */
async function interruptedRunSettled(options: MantadSlotOptions): Promise<boolean> {
  const { active } = await readMantadActivationRecord(options)
  const liveness = active ? await slotLiveness(options, mantadSlotDir(options, active)) : null
  return liveness === null || liveness === 'LIVE' || mantadLivenessProvenExited(liveness)
}

/**
 * A slot this wake started and saw ready. 'serving' is only a LIVE PID, which doesn't prove the
 * server answers; callers that then probe it end the streak themselves.
 */
function isStartedWake(result: unknown): boolean {
  return (
    typeof result === 'object' &&
    result !== null &&
    'outcome' in result &&
    result.outcome === 'started'
  )
}

function serializedWake<T>(
  options: MantadSlotOptions,
  run: (host: string) => Promise<T>
): Promise<T> {
  const host = wakeHostKey(options)
  // Serialize per host before remote work so reconnect cannot race an earlier wake's unexplained fence.
  const prior = runningWakes.get(host)
  const wake = (async (): Promise<T> => {
    await prior?.catch(() => {})
    const result = await run(host)
    if (isStartedWake(result)) {
      endMantadLaunchBlockStreaksOn(options.conn)
    }
    return result
  })()
  runningWakes.set(host, wake)
  void wake
    .catch(() => {})
    .finally(() => {
      if (runningWakes.get(host) === wake) {
        runningWakes.delete(host)
      }
    })
  return wake
}

async function wakeAfterPrior(
  options: MantadSlotOptions,
  host: string,
  onStarting: () => void,
  mayLaunch: () => boolean
): Promise<MantadManagedGatedWake> {
  const before = await readMantadActivationRecord(options)
  if (!before.active) {
    return { outcome: 'not-activated' }
  }
  const liveness = await slotLiveness(options, mantadSlotDir(options, before.active))
  if (!mantadLivenessProvenExited(liveness)) {
    await forgetSettledInterruptedWake(options, host, liveness === 'LIVE')
    return { outcome: liveness === 'LIVE' ? 'serving' : 'unverifiable' }
  }
  if (!(await mantadActivationFenceExists(options))) {
    interruptedWakes.delete(host)
  } else if (!(await releaseOwnInterruptedWakeFence(options, host))) {
    // Recovery can relaunch the slot, so a refused launch skips it too.
    if (!mayLaunch()) {
      return { outcome: 'launch-refused' }
    }
    const recovered = await recoverAbandonedFence(options, onStarting)
    if (recovered) {
      return recovered
    }
  }
  return underReclaimableFence(
    options,
    host,
    async (): Promise<MantadManagedGatedWake> => {
      // Other clients may change the active slot; reread under the fence.
      const active = (await readMantadActivationRecord(options)).active
      if (!active) {
        return { outcome: 'not-activated' }
      }
      if (!mayLaunch()) {
        return { outcome: 'launch-refused' }
      }
      const identity = await resolveMantadSlotIdentity(options, active)
      onStarting()
      return { outcome: 'started', readiness: await ensureMantadSlotServing(options, identity) }
    },
    (): MantadManagedWake => ({ outcome: 'fenced' })
  )
}

/** Recover abandoned journals under stale, previous-boot or proven-exited fences; busy runs retain ownership. */
async function recoverAbandonedFence(
  options: MantadSlotOptions,
  onStarting: () => void
): Promise<MantadManagedWake | null> {
  const recovery = await recoverInterruptedMantadActivation(options)
  switch (recovery.outcome) {
    case 'none':
      return null
    case 'pending':
      return { outcome: 'fenced' }
    case 'refused': {
      // A failed launch inside recovery is still a failed run.
      const failure = recovery.launchFailure ? { launchFailure: recovery.launchFailure } : {}
      // Retry unverifiable recovery at the next fence check, as with a busy owner.
      return recovery.code === MANTAD_RECOVERY_UNVERIFIABLE_CODE
        ? { outcome: 'fenced', ...failure }
        : {
            outcome: 'recovery-refused',
            reason: recovery.reason,
            ...failure,
            ...(recovery.launchBlocked ? { launchBlocked: recovery.launchBlocked } : {})
          }
    }
    case 'recovered':
      if (!recovery.readiness) {
        return { outcome: 'not-activated' }
      }
      onStarting()
      return { outcome: 'started', readiness: recovery.readiness }
  }
}

const runningWakes = new Map<string, Promise<unknown>>()

const interruptedWakes = new Map<string, string>()

function wakeOwnerPath(options: MantadSlotOptions): string {
  return joinRemotePath(
    options.host,
    mantadActivationFenceLockDir(options.host, options.remoteHome),
    MANTAD_FENCE_OWNER_FILENAME
  )
}

function wakeHostKey(options: MantadSlotOptions): string {
  return `${options.conn.getTarget().id}\0${options.remoteHome}`
}

/**
 * A serving slot skips the fence branch that clears an interrupted wake's token, which would
 * keep the one-fence wake off until restart. Forget it once its fence is gone or another owner's;
 * an unanswered probe proves neither, so the token stays. A fence still ours whose dropped launch
 * did start the slot (proven LIVE, no journal) is released, or deploys would wait for it to age out.
 */
async function forgetSettledInterruptedWake(
  options: MantadSlotOptions,
  host: string,
  slotLive: boolean
): Promise<void> {
  const token = interruptedWakes.get(host)
  if (!token) {
    return
  }
  try {
    const owner = (await mantadActivationFenceExists(options))
      ? await readBoundedMantadRemoteRecord(options, wakeOwnerPath(options), 64)
      : null
    const ours = owner?.state === 'present' && owner.raw.trim() === token
    if (ours && slotLive && !(await readMantadActivationTransaction(options))) {
      // The release command re-proves the owner token on the host before removing anything.
      await releaseMantadActivationFence(options, token)
    } else if (ours || owner?.state === 'absent') {
      return
    }
    if (interruptedWakes.get(host) === token) {
      interruptedWakes.delete(host)
    }
  } catch {
    // Unverifiable: keep the token for the next wake.
  }
}

/** Reclaim only this client's journal-free interrupted fence after proving slot exit. */
async function releaseOwnInterruptedWakeFence(
  options: MantadSlotOptions,
  host: string
): Promise<boolean> {
  const token = interruptedWakes.get(host)
  if (!token || (await readMantadActivationTransaction(options))) {
    return false
  }
  // A new owner may not have written its token yet; absence cannot prove this fence ours.
  const owner = await readBoundedMantadRemoteRecord(options, wakeOwnerPath(options), 64)
  if (owner.state !== 'present' || owner.raw.trim() !== token) {
    interruptedWakes.delete(host)
    return false
  }
  await releaseMantadActivationFence(options, token)
  interruptedWakes.delete(host)
  return true
}
