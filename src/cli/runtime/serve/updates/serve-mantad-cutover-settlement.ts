/** Ends a cutover on one proven slot. */
import type { MantadPendingActivationIntent } from '../../../../shared/remote-runtime/serve-supervisor/mantad-supervised-update-handoff'
import type { MantadActivationLockControl } from '../../../../main/managed-server/activation/mantad-activation-lock'
import type {
  MantadActivationRecord,
  MantadBaseIdentity,
  MantadStateSnapshot
} from '../../../../main/managed-server/activation/mantad-activation-record'
import type { MantadActivateTransaction } from '../../../../main/managed-server/activation/mantad-activation-transaction'
import type {
  MantadSlotIdentity,
  MantadSlotOptions
} from '../../../../main/managed-server/activation/mantad-recovery-slot'
import {
  putTransactionIncumbentBack,
  readRemoteMantadBuildHash,
  resolveMantadSlotIdentity,
  withActivatedVersion,
  withMantadActivationCandidateReady,
  writeMantadActivationRecord,
  writeMantadActivationTransaction
} from '../../../../main/managed-server/mantad-serve-update-runtime'
import { baseOutranksActiveSlot } from './serve-mantad-slot-selection'
import { readSupervisedMantadBase } from './serve-mantad-supervised-base'
import { supervisedMantadRecoveryOptions } from './serve-mantad-recovery-options'
import {
  clearMantadUpdateFailureNotice,
  writeMantadUpdateFailureNotice
} from './serve-mantad-pending-intent'

/** Identifies the build to return to on rollback, matching boot selection when a newer base build outranks the record. */
export async function resolveCutoverIncumbent(options: {
  appRoot: string
  userDataPath: string
  fromVersion: string
  recordBefore: MantadActivationRecord
  slotOpts: MantadSlotOptions
}): Promise<{
  incumbent: MantadSlotIdentity
  previousBase?: MantadBaseIdentity
  effectiveRecordBefore: MantadActivationRecord
}> {
  const { recordBefore, slotOpts } = options
  const base = await readSupervisedMantadBase(options.appRoot, options.userDataPath)
  const incumbentIsBase = !recordBefore.active || baseOutranksActiveSlot(base, recordBefore)
  const recorded = incumbentIsBase ? base?.appVersion : recordBefore.activeAppVersion
  if (recorded !== options.fromVersion) {
    throw new Error(
      `server ${options.fromVersion} asked for the update, but the profile records ${recorded ?? 'no build'}.`
    )
  }
  if (!incumbentIsBase && recordBefore.active) {
    return {
      incumbent: await resolveMantadSlotIdentity(slotOpts, recordBefore.active),
      effectiveRecordBefore: recordBefore
    }
  }
  if (!base) {
    throw new Error('the base build is missing.')
  }
  const { mantadVersion, dir: remoteDir } = await base.build()
  const buildHash = await readRemoteMantadBuildHash(slotOpts, remoteDir)
  return {
    incumbent: { version: mantadVersion, remoteDir, buildHash },
    previousBase: { mantadVersion, buildHash },
    effectiveRecordBefore: { ...recordBefore, active: null, activeAppVersion: undefined }
  }
}

/** Journal first, then the record: a crash between the two is finished by recovery, never undone. */
export async function commitActivatedMantadSlot(options: {
  slotOpts: MantadSlotOptions
  userDataPath: string
  intent: MantadPendingActivationIntent
  recordBefore: MantadActivationRecord
  snapshot: MantadStateSnapshot | null
  transaction: MantadActivateTransaction
  /** The base build a first cutover replaces; boot rollback returns to it only against this identity. */
  previousBase: MantadBaseIdentity | undefined
}): Promise<void> {
  const now = new Date()
  const recordAfter = withActivatedVersion(
    options.recordBefore,
    options.intent.candidateVersion,
    options.snapshot,
    now,
    options.intent.candidateAppVersion,
    options.previousBase
  )
  await writeMantadActivationTransaction(
    options.slotOpts,
    withMantadActivationCandidateReady(options.transaction, recordAfter, now)
  )
  await writeMantadActivationRecord(options.slotOpts, recordAfter)
  // A notice from an earlier attempt at this version would contradict the commit.
  await clearMantadUpdateFailureNotice(options.userDataPath).catch(() => undefined)
}

/**
 * The candidate never committed, so the snapshot is put back over anything it wrote, under the
 * profile's exclusive admission. If another owner is live or the restore cannot be done, fence,
 * journal and snapshot stay and nothing is started.
 */
export async function settleUnactivatedMantadCandidate(options: {
  slotOpts: MantadSlotOptions
  userDataPath: string
  intent: MantadPendingActivationIntent
  transaction: MantadActivateTransaction
  incumbent: MantadSlotIdentity
  /** False while the candidate was never spawned, so there is no state to compare. */
  launched: boolean
  lock: MantadActivationLockControl
  why: string
}): Promise<{ restored: true } | { restored: false; reason: string }> {
  const { intent, transaction } = options
  const failure = await putTransactionIncumbentBack(
    supervisedMantadRecoveryOptions({ ...options.slotOpts, userDataPath: options.userDataPath }),
    options.lock,
    {
      transactionStartedAt: transaction.startedAt,
      launchedVersion: options.launched ? intent.candidateVersion : null,
      incumbent: options.incumbent,
      restoreState: options.launched ? transaction.snapshot : null,
      candidateProcess: transaction.candidateProcess
    },
    // This run saw only its own child exit; whether anything else owns the profile is probed afresh.
    false
  )
  const reason = failure
    ? `Update to ${intent.candidateAppVersion} failed (${options.why}) and candidate slot ` +
      `${intent.candidateVersion} is stopped, but the previous build was not restored: ${failure} ` +
      `The activation fence, journal and snapshot ${transaction.snapshot.dirName} are retained.`
    : `Update to ${intent.candidateAppVersion} failed and was rolled back to ${intent.fromVersion}: ${options.why}`
  await writeMantadUpdateFailureNotice(options.userDataPath, intent.candidateAppVersion, reason)
  return failure ? { restored: false, reason } : { restored: true }
}
