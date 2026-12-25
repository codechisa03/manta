/** Resume through the original readiness gate before undoing: the candidate may already serve changed state, and stopping it could require operator consent before anything can serve again. */
import type { ServeReadiness } from '../../server/serve-readiness'
import { withActivatedVersion } from './mantad-activation-record'
import { writeMantadActivationRecord } from './mantad-activation-record-store'
import type { MantadActivateTransaction } from './mantad-activation-transaction'
import { writeMantadActivationTransaction } from './mantad-activation-transaction-store'
import { withMantadActivationCandidateReady } from './mantad-activation-transaction-transitions'
import { MantadActiveReadinessError } from './mantad-active-readiness'
import { mantadLivenessProvenExited } from '../install/mantad-remote-launch'
import {
  MANTAD_RECOVERY_CHANGED_STATE_CODE,
  type MantadManagedRefusal
} from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import {
  ensureMantadSlotServing,
  mantadSlotDir,
  resolveMantadSlotIdentity,
  slotLiveness
} from './mantad-recovery-slot'
import type { MantadIncumbentRecoveryOptions } from './mantad-incumbent-recovery'
import { isMantadLaunchFailure } from './mantad-launch-failure'

/** Under the held fence, return null (or the candidate's launch failure) for undo; a refusal leaves the host untouched for an operator. */
export async function resumeInterruptedMantadCandidate(
  options: MantadIncumbentRecoveryOptions,
  transaction: MantadActivateTransaction
): Promise<ServeReadiness | MantadManagedRefusal | { launchFailure: Error } | null> {
  const snapshotState = transaction.snapshot.state
  const incumbent = transaction.recordBefore.active
  if (
    transaction.phase !== 'snapshot-captured' ||
    snapshotState === 'pending' ||
    // A serving incumbent holds the port and instance lock; undo keeps it.
    (incumbent !== null &&
      !mantadLivenessProvenExited(await slotLiveness(options, mantadSlotDir(options, incumbent))))
  ) {
    return null
  }
  const candidate = await resolveMantadSlotIdentity(options, transaction.candidateVersion)
  const candidateLiveness = await slotLiveness(options, candidate.remoteDir)
  // Old journals lack candidate app version, so commit would drop downgrade protection; undo a possibly serving candidate only with consent.
  if (transaction.candidateAppVersion === undefined) {
    if (mantadLivenessProvenExited(candidateLiveness) || options.acceptChangedState) {
      return null
    }
    if (candidateLiveness === 'UNKNOWN') {
      throw new Error(`Could not tell whether mantad ${transaction.candidateVersion} is running.`)
    }
    return {
      outcome: 'refused',
      verdict: 'live',
      code: MANTAD_RECOVERY_CHANGED_STATE_CODE,
      reason:
        `An older Manta left version ${transaction.candidateVersion} running without finishing ` +
        'its update, and did not record which app started it, so it was neither committed nor ' +
        'stopped. Recover to stop it, restore the prelaunch snapshot and restart the previous ' +
        'build; what it changed is discarded.'
    }
  }
  // Undo must rule out an unprovable candidate before starting another slot.
  if (candidateLiveness === 'UNKNOWN') {
    return null
  }
  let readiness: ServeReadiness
  try {
    readiness = await ensureMantadSlotServing(options, candidate)
  } catch (error) {
    // Only candidate evidence permits undo; unanswered hosts retain the fence.
    if (error instanceof MantadActiveReadinessError && error.verdict !== 'unverifiable') {
      // Undo still follows; the failed candidate launch is a failed run all the same.
      return isMantadLaunchFailure(error) ? { launchFailure: error } : null
    }
    throw error
  }
  const now = new Date()
  const recordAfter = withActivatedVersion(
    transaction.recordBefore,
    transaction.candidateVersion,
    snapshotState === 'captured'
      ? {
          dirName: transaction.snapshot.dirName,
          takenBeforeVersion: transaction.candidateVersion,
          readableByVersion: incumbent,
          takenAt: transaction.startedAt
        }
      : null,
    now,
    transaction.candidateAppVersion ?? undefined
  )
  await writeMantadActivationTransaction(
    options,
    withMantadActivationCandidateReady(transaction, recordAfter, now)
  )
  await writeMantadActivationRecord(options, recordAfter)
  return readiness
}
