/** Cuts a supervised server over to a staged build under the activation journal, so any interruption ends on one proven slot. */
import { randomUUID } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import type { ProcessSpec } from '@manta/process-host/process-spec'
import { errorMessage } from '../../../../shared/errors/error-message'
import { MANTAD_STARTUP_READINESS_TIMEOUT_MS } from '../../../../shared/remote-runtime/mantad-distribution/mantad-profile-preflight'
import type { ServeMantaAppArgs } from '../../../../shared/remote-runtime/serve-supervisor/mantad-serve-argv'
import type { MantadHostTransport } from '../../../../main/managed-server/install/mantad-host-transport'
import {
  captureMantadActivationSnapshot,
  computeRemoteInstallDir,
  createMantadActivationTransaction,
  MANTAD_INSTALL_MODEL,
  mantadSnapshotDirName,
  readMantadActivationRecordStrict,
  readMantadCandidateProcess,
  resolveMantadActivationReadinessTimeout,
  withMantadActivationCandidateProcess,
  withMantadActivationIncumbentStopped,
  withMantadActivationLock,
  withMantadActivationSnapshot,
  writeMantadActivationTransaction
} from '../../../../main/managed-server/mantad-serve-update-runtime'
import type { RemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { mantadServeProcessSpec } from '../startup/serve-mantad-launch'
import { supervisedStopSignal } from '../supervision/serve-supervised-stop'
import { candidateFailureIsBuns } from './serve-mantad-bun-watch'
import { launchForegroundCandidate } from './serve-mantad-candidate-launch'
import {
  commitActivatedMantadSlot,
  resolveCutoverIncumbent,
  settleUnactivatedMantadCandidate
} from './serve-mantad-cutover-settlement'
import {
  claimPendingMantadActivationIntent,
  consumePendingMantadActivationIntent,
  refusePendingMantadActivationIntent,
  type ServeChildExit
} from './serve-mantad-pending-intent'
import type {
  RunningMantadCandidate,
  SupervisedMantadCutoverResult
} from './serve-mantad-cutover-result'
import { resolveMantadSlotRuntime } from './serve-mantad-pinned-runtime'
import {
  rememberSupervisorFenceTokens,
  reserveSupervisedProfileState,
  supervisedMantadSlotOptions
} from './serve-mantad-recovery-options'

export async function executeSupervisedMantadCutover(options: {
  appRoot: string
  userDataPath: string
  args: ServeMantaAppArgs
  baseEnv: NodeJS.ProcessEnv
  webClientRoot?: string
  speechRecognizerDir?: string
  appImagePath?: string
  /** How the server that may have requested the cutover ended. */
  exit: ServeChildExit
  conn: MantadHostTransport
  host: RemoteHostPlatform
  spawnChild: (spec: ProcessSpec) => ChildProcess
  readinessTimeoutMs?: number
  log?: (line: string) => void
}): Promise<SupervisedMantadCutoverResult> {
  const { userDataPath } = options
  const isStopped = (): boolean => supervisedStopSignal().aborted
  const claimed = await claimPendingMantadActivationIntent({
    userDataPath,
    exit: options.exit,
    isStopped
  })
  if (claimed.kind !== 'intent') {
    return claimed
  }
  const { intent } = claimed
  const { candidateVersion } = intent
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`))
  const slotOpts = supervisedMantadSlotOptions(options)
  rememberSupervisorFenceTokens(userDataPath)

  let running: RunningMantadCandidate | null = null
  let reservation: ReturnType<typeof reserveSupervisedProfileState> | undefined
  const unreserve = (): void => void reservation?.release()
  const activated = (): SupervisedMantadCutoverResult => ({ kind: 'activated', running })
  try {
    return await withMantadActivationLock<SupervisedMantadCutoverResult>(
      slotOpts,
      async (lock) => {
        const refuse = async (why: string): Promise<SupervisedMantadCutoverResult> => {
          await refusePendingMantadActivationIntent(userDataPath, intent, why)
          return { kind: 'rolled-back' }
        }
        const recordBefore = await readMantadActivationRecordStrict(slotOpts)
        const candidateDir = computeRemoteInstallDir(
          MANTAD_INSTALL_MODEL,
          userDataPath,
          candidateVersion
        )
        const runtime = await resolveMantadSlotRuntime(options, candidateDir)
        if (!runtime) {
          const reason = `candidate slot ${candidateVersion} is missing its runtime executable.`
          await refuse(reason)
          return { kind: 'rolled-back', rejected: { intent, reason } }
        }
        // Without a provable way back the incumbent is restarted rather than replaced.
        let resolved
        try {
          resolved = await resolveCutoverIncumbent({
            appRoot: options.appRoot,
            userDataPath,
            fromVersion: intent.fromVersion,
            recordBefore,
            slotOpts
          })
        } catch (error) {
          return refuse(`the build to return to could not be identified: ${errorMessage(error)}`)
        }
        const { incumbent, previousBase, effectiveRecordBefore } = resolved
        if (isStopped()) {
          await refuse('the server was stopped before the cutover.')
          return { kind: 'interrupted' }
        }

        const startedAt = new Date()
        let transaction = withMantadActivationIncumbentStopped(
          createMantadActivationTransaction({
            transactionId: randomUUID(),
            candidateVersion,
            appVersion: intent.candidateAppVersion,
            recordBefore,
            snapshotDirName: mantadSnapshotDirName(candidateVersion, startedAt.getTime()),
            now: startedAt
          }),
          startedAt
        )
        // One write at a time, and settlement waits for the last: a late write must not outlive the fence.
        let journaling = Promise.resolve()
        const journal = (next: typeof transaction): Promise<void> => {
          transaction = next
          journaling = journaling.then(() => writeMantadActivationTransaction(slotOpts, next))
          return journaling
        }
        await journal(transaction)
        lock.retainOnError()
        await consumePendingMantadActivationIntent(userDataPath)

        // The identity write of a candidate that already ended must land before settlement drains the journal.
        let arming: Promise<void> | undefined
        const settle = async (
          why: string,
          launched: boolean,
          restoredResult: SupervisedMantadCutoverResult
        ): Promise<SupervisedMantadCutoverResult> => {
          await arming?.catch(() => undefined)
          await journaling.catch(() => undefined)
          unreserve()
          const settled = await settleUnactivatedMantadCandidate({
            slotOpts,
            userDataPath,
            intent,
            transaction,
            incumbent,
            launched,
            lock,
            why
          })
          log(`[serve] Server update to ${intent.candidateAppVersion} was not applied: ${why}`)
          return settled.restored ? restoredResult : { kind: 'fenced', reason: settled.reason }
        }
        const rolledBack: SupervisedMantadCutoverResult = { kind: 'rolled-back' }

        if (isStopped()) {
          return settle('the server was stopped before the cutover.', false, {
            kind: 'interrupted'
          })
        }
        // No other server is admitted from the snapshot until the candidate holds the profile lock.
        try {
          reservation = reserveSupervisedProfileState(userDataPath)
        } catch (error) {
          return settle(`the profile is in use: ${errorMessage(error)}`, false, rolledBack)
        }
        const captured = await captureMantadActivationSnapshot(
          slotOpts,
          transaction,
          effectiveRecordBefore
        )
        if (captured.state === 'failed') {
          const detail = captured.reason ? `: ${captured.reason}` : ''
          return settle(`profile state could not be snapshotted${detail}.`, false, rolledBack)
        }
        await journal(withMantadActivationSnapshot(transaction, captured.state, new Date()))
        if (isStopped()) {
          return settle('the server was stopped during the cutover.', false, {
            kind: 'interrupted'
          })
        }

        const spec = mantadServeProcessSpec(
          {
            kind: 'mantad',
            runtime: runtime.runtime,
            // Node slots boot through the launcher (digest-verified); standalone Bun slots run their embedded server directly.
            entry: runtime.launcherEntry,
            version: candidateVersion
          },
          options.args,
          userDataPath,
          options.baseEnv,
          options.webClientRoot,
          options.speechRecognizerDir,
          options.appImagePath,
          { candidateTransactionId: transaction.transactionId }
        )
        log(
          `[serve] Starting candidate server ${intent.candidateAppVersion} (${candidateVersion}).`
        )
        const launchedAt = Date.now()
        let commit: Promise<void> | undefined
        const judged = await launchForegroundCandidate({
          spec,
          transactionId: transaction.transactionId,
          spawnChild: options.spawnChild,
          expected: { buildHash: intent.buildHash, fullVersion: candidateVersion },
          timeoutMs: resolveMantadActivationReadinessTimeout(
            options.readinessTimeoutMs,
            MANTAD_STARTUP_READINESS_TIMEOUT_MS
          ),
          // Journaled before the child may take the profile, so recovery can stop exactly this process.
          beforeArm: (child) =>
            (arming = (async () => {
              const candidateProcess =
                child.pid === undefined ? null : await readMantadCandidateProcess(child.pid)
              if (!candidateProcess) {
                throw new Error('the candidate process could not be identified.')
              }
              await journal(
                withMantadActivationCandidateProcess(transaction, candidateProcess, new Date())
              )
              reservation?.releaseOnceOwnedBy(candidateProcess)
            })()),
          commit: () =>
            (commit = journaling.then(() =>
              commitActivatedMantadSlot({
                slotOpts,
                userDataPath,
                intent,
                recordBefore: effectiveRecordBefore,
                snapshot: captured.snapshot,
                transaction,
                previousBase
              })
            ))
        })
        if (judged.outcome === 'activated') {
          running = {
            version: candidateVersion,
            isBun: runtime.isStandalone,
            startedAt: launchedAt,
            spec,
            child: judged.child,
            handoff: judged.handoff
          }
          log(`[serve] Activated server ${intent.candidateAppVersion} (${candidateVersion}).`)
          return activated()
        }
        if (commit) {
          // Once a commit write began, only the journal can say which slot owns the profile.
          const committed = await commit.then(
            () => true,
            () => false
          )
          if (committed) {
            return isStopped() ? { kind: 'interrupted' } : activated()
          }
          lock.retain()
          return {
            kind: 'unresolved',
            reason: `The commit of server ${candidateVersion} did not finish; the activation journal decides at the next start.`
          }
        }
        return judged.outcome === 'rejected'
          ? settle(
              judged.reason,
              true,
              runtime.isStandalone && !judged.excused && candidateFailureIsBuns(judged.exit)
                ? { kind: 'rolled-back', rejected: { intent, reason: judged.reason } }
                : rolledBack
            )
          : settle('the server was stopped during the cutover.', true, { kind: 'interrupted' })
      },
      () => ({ kind: 'unresolved', reason: 'Another run holds the activation fence.' })
    )
  } catch (error) {
    // A committed, running candidate stays adopted even if releasing its fence failed.
    if (running) {
      return activated()
    }
    const reason = `The cutover to server ${candidateVersion} stopped early: ${errorMessage(error)}`
    log(`[serve] ${reason}`)
    return { kind: 'unresolved', reason }
  } finally {
    unreserve()
  }
}
