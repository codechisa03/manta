/** Journal durably before mutation so interrupted deploys can finish or recover. Release the fence only once the host is provably settled on one slot. */
import { describeMantadLaunchCheck, MantadLaunchBlockedError } from './mantad-launch-blocked'
import { mantadRemoteBaseDir } from '../install/mantad-remote-windows-node'
import { randomUUID } from 'node:crypto'
import type { MantadDeployOptions, MantadDeployResult } from '../install/mantad-remote-deploy'
import { withActivatedVersion } from './mantad-activation-record'
import {
  readMantadActivationRecord,
  writeMantadActivationRecord
} from './mantad-activation-record-store'
import { launchAndJudgeMantadSlot } from './mantad-candidate-launch-verdict'
import { refuseIncompleteRecount } from './mantad-update-plan'
import {
  asksCandidateForLiveDaemons,
  awaitsCandidateDaemonProbe,
  censusForLockedRecord,
  countedLockedRecord,
  mantadUpdatePlanner,
  type MantadUpdatePlan
} from './mantad-activation-census'
import { runFencedStop } from './mantad-fenced-stop'
import { readRemoteMantadManagedStopTarget } from '../lifecycle/mantad-managed-remote-stop'
import { MANTAD_UPDATE_CHATS_UNCOUNTED_CODE } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import { MANTAD_LOG_FILENAME } from '../install/mantad-remote-host-support'
import {
  MANTAD_SNAPSHOT_SPACE_INSUFFICIENT_CODE,
  mantadSnapshotRoomRefusal
} from '../host-state/mantad-snapshot-room'
import { mantadSnapshotDirName } from '../host-state/mantad-state-snapshot'
import { captureMantadActivationSnapshot } from './mantad-activation-snapshot-capture'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { computeLocalMantadBuildHash } from '../install/mantad-local-build-hash'
import { preflightMantadCandidate } from './mantad-candidate-preflight'
import type { MantadActivationLockControl } from './mantad-activation-lock'
import type { MantadActivateTransaction } from './mantad-activation-transaction'
import {
  createMantadActivationTransaction,
  withMantadActivationCandidateReady,
  withMantadActivationStopRequest,
  withMantadActivationIncumbentStopped,
  withMantadActivationSnapshot
} from './mantad-activation-transaction-transitions'
import { writeMantadActivationTransaction } from './mantad-activation-transaction-store'
import { execMantadRemoteOr, withoutAbortSignal } from '../install/mantad-remote-runtime-control'
import {
  initialMantadActivationAdmissionCommand,
  parseInitialMantadActivationAdmission
} from './mantad-initial-activation-admission'
import { mantadSlotDir, type MantadSlotIdentity } from './mantad-recovery-slot'
import {
  resolveTransactionIncumbent,
  restartAfterSnapshotFailure,
  restoreAfterRejectedCandidate,
  stopTransactionIncumbent
} from './mantad-transaction-incumbent'
import { withMantadLogTail } from '../install/mantad-remote-log-tail'
import { mantadCandidateLaunchFailureCode } from '../../mantad/diagnostics/mantad-host-unavailable'
import { errorMessage } from '../../../shared/errors/error-message'

type Outcome = Extract<MantadDeployResult, { outcome: 'installed-not-activated' }>

export const MANTAD_ACTIVATION_POLICY_REFUSED_CODE = 'mantad_activation_policy_refused'

export async function activateInstalledMantad(
  options: MantadDeployOptions & { localMantadDir: string },
  fullVersion: string,
  remoteDir: string,
  lock: MantadActivationLockControl
): Promise<MantadDeployResult> {
  const now = options.now ?? ((): Date => new Date())
  const notActivated = (
    code: string,
    reason: string,
    extra: Pick<
      Outcome,
      'startCheckFailed' | 'forceable' | 'liveTerminals' | 'firstBlockingChatTitle'
    > = {}
  ): Outcome => ({ outcome: 'installed-not-activated', fullVersion, code, reason, ...extra })
  const deferred = (defer: Extract<MantadUpdatePlan, { action: 'defer' }>): Outcome =>
    notActivated(defer.code, defer.reason, {
      ...(defer.firstBlockingChatTitle
        ? { firstBlockingChatTitle: defer.firstBlockingChatTitle }
        : {}),
      ...(defer.forceable ? { forceable: true as const } : {}),
      ...(defer.liveTerminals !== undefined ? { liveTerminals: defer.liveTerminals } : {})
    })
  const record = await readMantadActivationRecord(options)
  const planFor = mantadUpdatePlanner(record, fullVersion, options.force)
  const census = censusForLockedRecord(options, record)
  let plan = planFor(census)
  if (plan.action === 'noop') {
    return { outcome: 'already-active', fullVersion }
  }
  const refusal = options.admitRecord?.(record, fullVersion)
  if (refusal) {
    return notActivated(MANTAD_ACTIVATION_POLICY_REFUSED_CODE, refusal)
  }
  // Read the candidate's identity before any stop: a bundle without the Node launcher
  // (e.g. a standalone Bun build) must refuse here, while the incumbent still serves.
  let candidateBuildHash: string
  try {
    candidateBuildHash = computeLocalMantadBuildHash(options.localMantadDir)
  } catch (error) {
    return notActivated(
      'mantad_candidate_identity_unreadable',
      `The ${fullVersion} bundle at ${options.localMantadDir} has no readable launcher to prove ` +
        `which build a launch serves: ${errorMessage(error)} Nothing was stopped.`,
      { startCheckFailed: true }
    )
  }
  const asksCandidate = asksCandidateForLiveDaemons(census, options.force)
  if (plan.action === 'defer' && !awaitsCandidateDaemonProbe(census, plan, asksCandidate)) {
    return deferred(plan)
  }
  const preflight = await preflightMantadCandidate(
    { ...options, remoteInstallDir: remoteDir, fullVersion },
    asksCandidate
  )
  if ('failure' in preflight) {
    return notActivated(preflight.code, preflight.failure, { startCheckFailed: true })
  }
  const { hostDaemonProtocols } = preflight
  plan = planFor(census, hostDaemonProtocols)
  if (plan.action === 'defer') {
    return deferred(plan)
  }

  // Proven not running and unstartable (#52171): it is never relaunched here, so its hash is not needed.
  let leaveStopped = census.incumbentStopped === true
  let incumbent: MantadSlotIdentity | null = null
  if (record.active) {
    const resolved = await resolveTransactionIncumbent(options, record.active, leaveStopped)
    if ('unverified' in resolved) {
      return notActivated(
        'mantad_incumbent_identity_unverifiable',
        `The active mantad ${record.active} build identity could not be verified before ` +
          `stopping it: ${resolved.unverified} Nothing was stopped.`
      )
    }
    incumbent = resolved
  } else {
    const admission = parseInitialMantadActivationAdmission(
      await execMantadRemoteOr(
        options,
        initialMantadActivationAdmissionCommand(
          options.host,
          options.userDataDir,
          remoteDir,
          options.nodePath
        )
      )
    )
    if (admission.decision === 'defer') {
      return notActivated(admission.code, admission.reason)
    }
  }

  // Scan snapshot room before recount so slow scans cannot outdate stop admission.
  const roomless = await mantadSnapshotRoomRefusal(options, record, fullVersion)
  if (roomless) {
    return notActivated(MANTAD_SNAPSHOT_SPACE_INSUFFICIENT_CODE, roomless)
  }

  const startedAt = now()
  let transaction: MantadActivateTransaction = createMantadActivationTransaction({
    transactionId: randomUUID(),
    candidateVersion: fullVersion,
    appVersion: options.appVersion,
    recordBefore: record,
    snapshotDirName: mantadSnapshotDirName(fullVersion, startedAt.getTime()),
    now: startedAt
  })
  const beginMutating = (): void => {
    lock.retainOnError()
    // After mutation starts, cancellation would strand a stopped host; finish or roll back.
    options = withoutAbortSignal(options)
  }
  if (incumbent) {
    const target =
      census.updateBlockingChats === 0
        ? await readRemoteMantadManagedStopTarget(options, incumbent.version)
        : null
    if (target?.state === 'refused') {
      return notActivated(target.code, target.reason)
    }
    if (target && !target.fencedManagedStop) {
      return notActivated(
        MANTAD_UPDATE_CHATS_UNCOUNTED_CODE,
        'This server cannot protect chats through shutdown. Try again when the host is idle.'
      )
    }
    // Recount immediately before stop; the initial census may predate a long upload.
    const fenced = await runFencedStop({
      admissionFenceId: target ? transaction.transactionId : undefined,
      recountCensus: (admissionFenceId) =>
        countedLockedRecord(options, record)
          ? options.recountCensus(admissionFenceId)
          : Promise.reject(new Error('not the incumbent this update counted')),
      releaseIncumbentAdmission: options.releaseIncumbentAdmission,
      now: () => now().getTime(),
      refuse: (recounted) => {
        const plan =
          refuseIncompleteRecount(census, recounted) ?? planFor(recounted, hostDaemonProtocols)
        return plan.action === 'defer' ? deferred(plan) : null
      },
      prepare: (admissionDeadline) => {
        if (target && admissionDeadline !== undefined) {
          lock.retainOnError()
          transaction = withMantadActivationStopRequest(
            transaction,
            target.context,
            admissionDeadline
          )
        }
        return writeMantadActivationTransaction(options, transaction)
      },
      stale: () =>
        notActivated(
          'mantad_update_terminal_census_unavailable',
          'The terminal count went stale before the current server could be stopped, so nothing ' +
            'was stopped. Manta will try the update again.'
        ),
      stop: (stillFenced) => {
        beginMutating()
        // A stop that signalled a live process proves the incumbent was serving after all.
        return stopTransactionIncumbent(
          options,
          incumbent,
          lock,
          () => {
            leaveStopped = false
          },
          remoteDir,
          transaction.stopRequest ? { request: transaction.stopRequest, stillFenced } : undefined
        )
      },
      stopMayHaveBeenSent: (unstopped) => unstopped === null || unstopped.stopMayBeUnderway
    })
    if ('refused' in fenced) {
      return fenced.refused
    }
    if (fenced.stopped) {
      return notActivated(
        'mantad_outgoing_stop_incomplete',
        `${fenced.stopped.reason} No snapshot was taken and the candidate was not started. Manta ` +
          'requires matching runtime readiness before signaling an incumbent and confirmed exit ' +
          'before snapshotting.'
      )
    }
  } else {
    await writeMantadActivationTransaction(options, transaction)
    beginMutating()
  }
  transaction = withMantadActivationIncumbentStopped(transaction, now())
  await writeMantadActivationTransaction(options, transaction)

  const captured = await captureMantadActivationSnapshot(options, transaction, record)
  if (captured.state === 'failed') {
    const { reason } = captured
    const restarted = incumbent
      ? ` The incumbent was stopped before snapshotting; ${await restartAfterSnapshotFailure(options, incumbent, lock, leaveStopped)}`
      : ''
    throw new Error(
      `Could not snapshot ${options.userDataDir} before activating ${fullVersion}` +
        `${reason ? `: ${reason}` : ''}. Manta's persisted state carries no schema version, so ` +
        'without a snapshot a rollback has no way back. Refusing to activate. Fix what stops ' +
        `the copy (often a full disk or quota on ${mantadRemoteBaseDir(options.host, options.remoteHome)}), ` +
        `then reconnect.${restarted}`
    )
  }
  const { snapshot } = captured
  transaction = withMantadActivationSnapshot(transaction, captured.state, now())
  await writeMantadActivationTransaction(options, transaction)

  const { verdict, launchError, launchOwnership, launchSpawnedPid } = await launchAndJudgeMantadSlot(
    options,
    {
      remoteInstallDir: remoteDir,
      fullVersion,
      buildHash: candidateBuildHash
    }
  )
  if (verdict.decision === 'reject') {
    const [code, reason] =
      launchError === undefined
        ? [verdict.code, verdict.reason]
        : [
            mantadCandidateLaunchFailureCode(launchError),
            // A guard refusal says which check refused; its connect-again advice is for launches.
            launchError instanceof MantadLaunchBlockedError
              ? `The candidate did not start because ${describeMantadLaunchCheck(launchError.reason)} (launch check ${launchError.reason}).`
              : `The candidate failed while starting: ${errorMessage(launchError)}`
          ]
    const restored = await restoreAfterRejectedCandidate(options, lock, {
      launchedDir: mantadSlotDir(options, transaction.candidateVersion),
      launchedVersion: transaction.candidateVersion,
      transactionStartedAt: transaction.startedAt,
      incumbent,
      restoreState: transaction.snapshot,
      leaveIncumbentStopped: leaveStopped,
      launchOwnership,
      launchSpawnedPid
    })
    const located =
      `${reason} Candidate stderr is at ` +
      `${joinRemotePath(options.host, remoteDir, MANTAD_LOG_FILENAME)}. ${restored}`
    return notActivated(code, await withMantadLogTail(options, remoteDir, located), {
      startCheckFailed: true
    })
  }

  const recordAfter = withActivatedVersion(record, fullVersion, snapshot, now(), options.appVersion)
  transaction = withMantadActivationCandidateReady(transaction, recordAfter, now())
  await writeMantadActivationTransaction(options, transaction)
  await writeMantadActivationRecord(options, recordAfter)
  return { outcome: 'installed-and-activated', fullVersion, verdict }
}
