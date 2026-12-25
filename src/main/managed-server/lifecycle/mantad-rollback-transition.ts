import { mantadRemoteBaseDir } from '../install/mantad-remote-windows-node'
import { randomUUID } from 'node:crypto'
import type { MantadRollbackOptions, MantadRollbackResult } from '../install/mantad-remote-rollback'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import { withRolledBackVersion } from '../activation/mantad-activation-record'
import { writeMantadActivationRecord } from '../activation/mantad-activation-record-store'
import { launchAndJudgeMantadSlot } from '../activation/mantad-candidate-launch-verdict'
import { assessMantadRollback } from './mantad-rollback-safety'
import { MANTAD_LOG_FILENAME } from '../install/mantad-remote-host-support'
import {
  captureMantadStateSnapshotCommand,
  mantadRollbackRescueDirName,
  parseMantadSnapshotCapture,
  parseMantadSnapshotPresence,
  parseMantadSnapshotRestore,
  probeMantadStateSnapshotCommand,
  restoreMantadStateSnapshotCommand
} from '../host-state/mantad-state-snapshot'
import {
  newestStateMtimeCommand,
  parseNewestStateMtimeSeconds
} from '../host-state/mantad-state-newest-mtime'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import type { MantadActivationLockControl } from '../activation/mantad-activation-lock'
import {
  rollbackStartingState,
  type MantadRollbackTransaction
} from '../activation/mantad-activation-transaction'
import {
  createMantadRollbackTransaction,
  withMantadRollbackPhase,
  withMantadRollbackRescue
} from '../activation/mantad-activation-transaction-transitions'
import { writeMantadActivationTransaction } from '../activation/mantad-activation-transaction-store'
import {
  ROLLBACK_STALE_COUNT,
  rollbackLiveChatRefusal,
  rollbackRecountRefusal
} from './mantad-rollback-admission'
import { createMantadManagedStopRequest } from './mantad-managed-remote-stop'
import { runFencedStop } from '../activation/mantad-fenced-stop'
import { execMantadRemoteOr, withoutAbortSignal } from '../install/mantad-remote-runtime-control'
import { execMantadStateMutationOr } from '../host-state/mantad-state-mutation-exec'
import {
  mantadSlotDir,
  resolveMantadSlotIdentity,
  type MantadSlotIdentity
} from '../activation/mantad-recovery-slot'
import { mantadSnapshotPath } from '../activation/mantad-incumbent-recovery'
import {
  putTransactionIncumbentBack,
  restoreAfterRejectedCandidate
} from '../activation/mantad-transaction-incumbent'
import {
  readMantadRollbackBarrierTarget,
  rollbackBarrierRefusal,
  stopIncumbentBehindTerminalBarrier
} from './mantad-rollback-terminal-barrier'
import { withMantadLogTail } from '../install/mantad-remote-log-tail'
import { errorMessage } from '../../../shared/errors/error-message'

async function stateWritesSinceActivation(options: MantadRollbackOptions): Promise<boolean | null> {
  const activatedAtSeconds = Math.floor(Date.parse(options.record.activatedAt ?? '') / 1000)
  if (!Number.isFinite(activatedAtSeconds)) {
    return null
  }
  const newest = parseNewestStateMtimeSeconds(
    await execMantadRemoteOr(
      options,
      newestStateMtimeCommand(
        options.host,
        options.userDataDir,
        mantadRemoteBaseDir(options.host, options.remoteHome)
      )
    )
  )
  return newest === null ? null : newest >= activatedAtSeconds
}

export async function rollbackMantadLocked(
  options: MantadRollbackOptions,
  lock: MantadActivationLockControl
): Promise<MantadRollbackResult> {
  const liveChats = rollbackLiveChatRefusal(options.census)
  if (liveChats) {
    return liveChats
  }
  const now = options.now ?? ((): Date => new Date())
  const snapshot = options.record.snapshot
  const presence = snapshot
    ? parseMantadSnapshotPresence(
        await execMantadRemoteOr(
          options,
          probeMantadStateSnapshotCommand(
            options.host,
            mantadSnapshotPath(options, snapshot.dirName),
            mantadRemoteBaseDir(options.host, options.remoteHome)
          )
        )
      )
    : 'absent'
  const safety = assessMantadRollback({
    record: options.record,
    snapshotPresent: presence === 'unverifiable' ? null : presence === 'present',
    census: options.census,
    targetDaemonProtocol: options.targetDaemonProtocol,
    stateWritesSinceActivation: await stateWritesSinceActivation(options)
  })
  if (safety.safety === 'unsafe') {
    return { outcome: 'refused', code: safety.code, reason: safety.reason }
  }
  if (!snapshot || !options.record.active) {
    return {
      outcome: 'refused',
      code: 'mantad_rollback_no_active',
      reason: 'No mantad version is active on this host, so there is nothing to roll back from.'
    }
  }
  let incumbent: MantadSlotIdentity
  try {
    incumbent = await resolveMantadSlotIdentity(options, options.record.active)
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return {
      outcome: 'refused',
      code: 'mantad_rollback_active_identity_unverifiable',
      reason: `The active mantad identity could not be verified: ${errorMessage(error)} Nothing was changed.`
    }
  }

  const barrierTarget = await readMantadRollbackBarrierTarget(options, incumbent.version)
  if (barrierTarget.state === 'refused') {
    return { outcome: 'refused', code: barrierTarget.code, reason: barrierTarget.reason }
  }
  const startedAt = now()
  let transaction: MantadRollbackTransaction = createMantadRollbackTransaction({
    transactionId: randomUUID(),
    incumbentVersion: incumbent.version,
    targetVersion: safety.target,
    recordBefore: options.record,
    recordAfter: withRolledBackVersion(options.record, startedAt),
    rescueDirName: mantadRollbackRescueDirName(incumbent.version, startedAt.getTime()),
    now: startedAt
  })
  const fenced = await runFencedStop({
    admissionFenceId: barrierTarget.fencedManagedStop ? transaction.transactionId : undefined,
    recountCensus: options.recountCensus,
    releaseIncumbentAdmission: options.releaseIncumbentAdmission,
    now: () => now().getTime(),
    refuse: (census) => rollbackRecountRefusal(census, barrierTarget.fencedManagedStop),
    prepare: (deadline) => {
      if (deadline !== undefined) {
        lock.retainOnError()
        transaction = {
          ...transaction,
          stopRequest: createMantadManagedStopRequest(
            barrierTarget.context,
            transaction.transactionId,
            deadline
          )
        }
      }
      return writeMantadActivationTransaction(options, transaction)
    },
    stale: () => ROLLBACK_STALE_COUNT,
    stop: (stillFenced) => {
      lock.retainOnError()
      // Cancellation after mutation could strand a stopped host; finish or recover instead.
      options = withoutAbortSignal(options)
      // Pre-lock census can go stale; the fenced stop supplies the terminal-safety proof.
      return stopIncumbentBehindTerminalBarrier(
        options,
        transaction.stopRequest ??
          createMantadManagedStopRequest(barrierTarget.context, transaction.transactionId),
        stillFenced
      )
    },
    // Withdrawn stops leave the incumbent serving and needing admission reopened.
    stopMayHaveBeenSent: (barrier) => barrier.state !== 'withdrawn'
  })
  if ('refused' in fenced) {
    return fenced.refused
  }
  const blocked = rollbackBarrierRefusal(fenced.stopped)
  if (blocked) {
    if (blocked.retainFence) {
      lock.retain()
    }
    const recovered = blocked.restartIncumbent
      ? ` ${await putIncumbentBack(options, lock, transaction, incumbent)}`
      : ''
    return { outcome: blocked.outcome, code: blocked.code, reason: blocked.reason + recovered }
  }
  transaction = withMantadRollbackPhase(transaction, 'incumbent-stopped', now())
  await writeMantadActivationTransaction(options, transaction)

  const rescue = parseMantadSnapshotCapture(
    await execMantadStateMutationOr(
      options,
      captureMantadStateSnapshotCommand(
        options.host,
        options.userDataDir,
        mantadSnapshotPath(options, transaction.rescue.dirName),
        mantadRemoteBaseDir(options.host, options.remoteHome)
      )
    )
  )
  if (rescue === 'failed') {
    const recovered = await putIncumbentBack(options, lock, transaction, incumbent)
    return {
      outcome: 'failed',
      code: 'mantad_rollback_rescue_snapshot_failed',
      reason:
        'The current state could not be preserved in a rescue snapshot, so the data root was ' +
        `not replaced. ${recovered}`
    }
  }
  transaction = withMantadRollbackRescue(transaction, rescue, now())
  await writeMantadActivationTransaction(options, transaction)

  // Restore before launching: older builds must never load newer state.
  const restored = parseMantadSnapshotRestore(
    await execMantadStateMutationOr(
      options,
      restoreMantadStateSnapshotCommand(
        options.host,
        options.userDataDir,
        mantadSnapshotPath(options, snapshot.dirName),
        mantadRemoteBaseDir(options.host, options.remoteHome)
      )
    )
  )
  if (restored !== 'restored') {
    const recovered = await putIncumbentBack(options, lock, transaction, incumbent)
    return {
      outcome: 'failed',
      code: 'mantad_rollback_restore_failed',
      reason: `The pre-activation snapshot could not be restored (${restored}). ${recovered}`
    }
  }
  transaction = withMantadRollbackPhase(transaction, 'rollback-state-restored', now())
  await writeMantadActivationTransaction(options, transaction)

  const targetDir = mantadSlotDir(options, safety.target)
  const { verdict, launchError, launchOwnership, launchSpawnedPid } = await launchAndJudgeMantadSlot(
    options,
    {
      remoteInstallDir: targetDir,
      fullVersion: safety.target,
      buildHash: options.targetBuildHash
    }
  )
  if (verdict.decision === 'reject') {
    const reason =
      launchError === undefined
        ? verdict.reason
        : `It failed while starting: ${errorMessage(launchError)}`
    const recovered = await restoreAfterRejectedCandidate(options, lock, {
      launchedDir: targetDir,
      launchedVersion: safety.target,
      transactionStartedAt: transaction.startedAt,
      incumbent,
      restoreState: rescueVerdict(transaction),
      launchedFromState: rollbackStartingState(transaction),
      launchOwnership,
      launchSpawnedPid
    })
    return {
      outcome: 'failed',
      code: launchError === undefined ? verdict.code : 'mantad_rollback_target_launch_failed',
      reason: await withMantadLogTail(
        options,
        targetDir,
        `The rollback target ${safety.target} did not come up healthy: ${reason} ${recovered} ` +
          `Its stderr is at ${joinRemotePath(options.host, targetDir, MANTAD_LOG_FILENAME)}.`
      )
    }
  }

  // Until target readiness is proven, active must still identify the recoverable incumbent.
  transaction = withMantadRollbackPhase(transaction, 'target-ready', now())
  await writeMantadActivationTransaction(options, transaction)
  await writeMantadActivationRecord(options, transaction.recordAfter)
  return {
    outcome: 'rolled-back',
    target: safety.target,
    discarded: safety.safety === 'lossy' ? safety.discards : [],
    verdict
  }
}

type RestoreState = Parameters<typeof putTransactionIncumbentBack>[2]['restoreState']

function rescueVerdict(transaction: MantadRollbackTransaction): RestoreState {
  return transaction.rescue.state === 'pending' ? null : transaction.rescue
}

async function putIncumbentBack(
  options: MantadRollbackOptions,
  lock: MantadActivationLockControl,
  transaction: MantadRollbackTransaction,
  incumbent: MantadSlotIdentity
): Promise<string> {
  const failure = await putTransactionIncumbentBack(options, lock, {
    transactionStartedAt: transaction.startedAt,
    launchedVersion: null,
    incumbent,
    restoreState: rescueVerdict(transaction)
  })
  return failure ?? `mantad ${incumbent.version} was restored and is serving again.`
}
