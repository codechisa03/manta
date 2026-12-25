// Reconcile interrupted transactions to the recorded slot and state; retain the fence whenever ownership remains unproven.
import type { ServeReadiness } from '../../server/serve-readiness'
import {
  mantadActivationTransactionRoot,
  planMantadTransactionRecovery,
  type MantadActivationTransaction
} from './mantad-activation-transaction'
import { readMantadActivationTransaction } from './mantad-activation-transaction-store'
import {
  readMantadActivationRecord,
  writeMantadActivationRecord
} from './mantad-activation-record-store'
import {
  mantadActivationFenceExists,
  withStaleMantadActivationRecoveryLock
} from './mantad-activation-lock'
import { RemoteInstallLockBusyError } from '../install/remote-install-lock'
import {
  dataRootOwnerAdmission,
  ensureMantadSlotServing,
  mantadSlotDir,
  resolveMantadSlotIdentity
} from './mantad-recovery-slot'
import { reconcileMantadDecommission } from '../lifecycle/mantad-decommission-recovery'
import { recoverFencedMantadStop } from '../lifecycle/mantad-decommission-stop'
import {
  recoverMantadIncumbent,
  type MantadIncumbentRecoveryOptions
} from './mantad-incumbent-recovery'
import type { MantadManagedRefusal } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import { resumeInterruptedMantadCandidate } from './mantad-interrupted-candidate-resume'
import { errorMessage } from '../../../shared/errors/error-message'
import { isMantadLaunchFailure } from './mantad-launch-failure'
import {
  clearMantadActivationFailure,
  lastMantadActivationFailure
} from './mantad-activation-failure-note'
import {
  MANTAD_RECOVERY_LAUNCH_BLOCKED_CODE,
  endMantadLaunchBlockStreak,
  MantadLaunchBlockedError,
  mantadLaunchBlockStreakKey,
  retryMantadLaunchBlock,
  mantadLaunchBlockedReason
} from './mantad-launch-blocked'

export type MantadActivationRecoveryResult =
  | { outcome: 'none' }
  | { outcome: 'pending'; code: string; reason: string }
  | {
      outcome: 'recovered'
      resolution: 'committed' | 'restored-incumbent'
      activeVersion: string | null
      readiness: ServeReadiness | null
    }
  /** A launch failure behind an unverifiable refusal still ended a run. */
  | (MantadManagedRefusal & {
      launchFailure?: Error
      /** The slot guard's refusal, so callers' retry ladders read its verdict instead of retrying it. */
      launchBlocked?: MantadLaunchBlockedError
    })

type MantadActivationRecoveryOptions = MantadIncumbentRecoveryOptions

export const MANTAD_RECOVERY_UNVERIFIABLE_CODE = 'mantad_recovery_unverifiable'

/** Both pre-fence answers, read moments ago on this connect; they only skip the same two reads. */
export type MantadActivationIdlePreRead = { transactionAbsent: boolean; fenceOpen: boolean }

export async function recoverInterruptedMantadActivation(
  options: MantadActivationRecoveryOptions,
  preRead?: MantadActivationIdlePreRead
): Promise<MantadActivationRecoveryResult> {
  const result = await recoverOnce(options, preRead)
  // Only a finished recovery is a settled start. 'none' precedes every launch, so ending the streak
  // there would keep a refusal that never clears looking self-clearing forever; pending and other
  // unverifiable answers leave the host as fenced as before. A ready launch ends it on its own.
  if (result.outcome === 'recovered') {
    endMantadLaunchBlockStreak(launchBlockStreakKey(options))
  }
  return result
}

/** The same streak the relaunch's own refusals count on (launchMantadAndAwaitReadiness). */
function launchBlockStreakKey(options: MantadActivationRecoveryOptions): string {
  return mantadLaunchBlockStreakKey(
    options.conn,
    mantadActivationTransactionRoot(options.host, options.remoteHome)
  )
}

async function recoverOnce(
  options: MantadActivationRecoveryOptions,
  preRead?: MantadActivationIdlePreRead
): Promise<MantadActivationRecoveryResult> {
  if (preRead?.transactionAbsent && preRead.fenceOpen) {
    return { outcome: 'none' }
  }
  try {
    if (
      !(await readMantadActivationTransaction(options)) &&
      !(await mantadActivationFenceExists(options))
    ) {
      return { outcome: 'none' }
    }
    return await withStaleMantadActivationRecoveryLock(options, async (lock) => {
      const transaction = await readMantadActivationTransaction(options)
      if (!transaction) {
        // Interrupted release can remove the journal before the fence; finishing release is enough.
        return { outcome: 'none' }
      }
      const result = await reconcileMantadTransaction(options, transaction)
      if (result.outcome !== 'recovered') {
        lock.retain()
      } else {
        clearMantadActivationFailure(options)
      }
      return result
    })
  } catch (error) {
    if (error instanceof RemoteInstallLockBusyError) {
      // The fence may be the one this desktop's failed run left: its cause is the real error.
      const lastFailure = lastMantadActivationFailure(options)
      const failed = lastFailure
        ? `The last activation from this desktop failed: ${lastFailure} `
        : ''
      return {
        outcome: 'pending',
        code: 'mantad_recovery_transaction_still_fresh',
        reason: `The activation fence is held by a run that may still be working. ${failed}Retry after the install lock recovery window.`
      }
    }
    const blocked = mantadLaunchBlockedReason(error)
    if (blocked !== null) {
      // Retried unverifiable work would hit the same refusal on every connect; surface a lasting one,
      // and a self-clearing one once it repeats, so no caller retries it silently without end.
      // The relaunch already counted its refusal; a raw one (no such path today) counts here.
      const retry =
        error instanceof MantadLaunchBlockedError
          ? error.retry
          : retryMantadLaunchBlock(launchBlockStreakKey(options), blocked, options.host.os)
      const launchBlocked = new MantadLaunchBlockedError(blocked, retry, {
        cause: error,
        context: 'recovery',
        os: options.host.os
      })
      return {
        outcome: 'refused',
        verdict: 'unverifiable',
        code: retry ? MANTAD_RECOVERY_UNVERIFIABLE_CODE : MANTAD_RECOVERY_LAUNCH_BLOCKED_CODE,
        reason: launchBlocked.message,
        launchBlocked
      }
    }
    return {
      outcome: 'refused',
      verdict: 'unverifiable',
      code: MANTAD_RECOVERY_UNVERIFIABLE_CODE,
      reason:
        `The interrupted activation could not be reconciled safely: ${errorMessage(error)} ` +
        'The host remains fenced.',
      ...(isMantadLaunchFailure(error) ? { launchFailure: error } : {})
    }
  }
}

/** Requires a held fence; unverifiable steps throw to preserve it. */
async function reconcileMantadTransaction(
  options: MantadActivationRecoveryOptions,
  transaction: MantadActivationTransaction
): Promise<MantadActivationRecoveryResult> {
  // Whatever the journal decides next, the child of the lost supervisor must not keep the profile.
  const candidateStop =
    transaction.operation === 'activate' && transaction.candidateProcess
      ? await options.stopForegroundCandidate?.(transaction.candidateProcess)
      : undefined
  const plan = planMantadTransactionRecovery(transaction, await readMantadActivationRecord(options))
  if (plan.action === 'refuse') {
    return { outcome: 'refused', verdict: 'unverifiable', code: plan.code, reason: plan.reason }
  }
  if (
    plan.action === 'undo' &&
    transaction.operation !== 'decommission' &&
    transaction.stopRequest
  ) {
    const stop = await recoverFencedMantadStop(options, transaction.stopRequest)
    if (stop.state === 'unsettled') {
      return {
        outcome: 'refused',
        verdict: stop.verdict,
        code:
          transaction.operation === 'rollback'
            ? 'mantad_recovery_rollback_stop_unsettled'
            : 'mantad_recovery_update_stop_unsettled',
        reason: stop.reason
      }
    }
    // Recovery resumes the incumbent without applying the older snapshot.
    if (options.skipIncumbentLaunch) {
      return {
        outcome: 'recovered',
        resolution: 'restored-incumbent',
        activeVersion: transaction.stopRequest.version,
        readiness: null
      }
    }
    return reconcileMantadDecommission(options, {
      action: 'keep-serving',
      version: transaction.stopRequest.version
    })
  }
  if (
    plan.action === 'confirm-decommissioned' ||
    plan.action === 'resume-stop' ||
    plan.action === 'keep-serving'
  ) {
    return reconcileMantadDecommission(options, plan)
  }
  if (plan.action === 'stabilize-committed' || plan.action === 'finish-commit') {
    const activeVersion = plan.action === 'finish-commit' ? plan.record.active : plan.activeVersion
    if (!activeVersion) {
      throw new Error('The committed activation record has no active version.')
    }
    if (candidateStop && candidateStop !== 'exited') {
      // The undo path proves ownership when it quiesces; a committed slot must not be started on less.
      const owner = await dataRootOwnerAdmission(options, mantadSlotDir(options, activeVersion))
      if (owner.decision !== 'proceed') {
        return {
          outcome: 'refused',
          verdict: 'unverifiable',
          code: owner.code,
          reason:
            `The committed server ${activeVersion} was not started: its journaled process could ` +
            `not be confirmed stopped (${candidateStop}) and the profile still has an owner. ${owner.reason}`
        }
      }
    }
    if (plan.action === 'finish-commit') {
      await writeMantadActivationRecord(options, plan.record)
    }
    return {
      outcome: 'recovered',
      resolution: 'committed',
      activeVersion,
      readiness: options.skipIncumbentLaunch
        ? null
        : await ensureMantadSlotServing(
            options,
            await resolveMantadSlotIdentity(options, activeVersion)
          )
    }
  }
  let launchFailure: Error | undefined
  if (
    !options.skipIncumbentLaunch &&
    transaction.operation === 'activate' &&
    plan.launchedVersion
  ) {
    const readiness = await resumeInterruptedMantadCandidate(options, transaction)
    if (readiness && 'outcome' in readiness) {
      return readiness
    }
    if (readiness && 'launchFailure' in readiness) {
      launchFailure = readiness.launchFailure
    } else if (readiness) {
      return {
        outcome: 'recovered',
        resolution: 'committed',
        activeVersion: transaction.candidateVersion,
        readiness
      }
    }
  }
  const fallbackIncumbent = await options.fallbackIncumbent?.(transaction.recordBefore)
  const recovery = await recoverMantadIncumbent(options, {
    transactionStartedAt: transaction.startedAt,
    launchedVersion: plan.launchedVersion,
    incumbent:
      fallbackIncumbent ??
      (plan.activeVersion ? await resolveMantadSlotIdentity(options, plan.activeVersion) : null),
    restoreState: plan.restoreState,
    launchedFromState: plan.launchedFromState,
    candidateProcess:
      transaction.operation === 'activate' ? transaction.candidateProcess : undefined
  })
  return recovery.outcome === 'refused'
    ? { ...recovery, ...(launchFailure ? { launchFailure } : {}) }
    : {
        outcome: 'recovered',
        resolution: 'restored-incumbent',
        activeVersion: fallbackIncumbent ? null : plan.activeVersion,
        readiness: recovery.readiness
      }
}
