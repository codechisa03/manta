// Only process-exited may commit; dispatched phases nest under prepared for released readers.
import {
  serializeMantadActivationRecord,
  withDeactivatedVersion,
  withDeactivatedVersionCommitted,
  type MantadActivationRecord
} from '../activation/mantad-activation-record'
import { MANTAD_ACTIVATION_TRANSACTION_SCHEMA_VERSION } from '../activation/mantad-activation-transaction-schema'
import type { MantadManagedStopRequest } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'

export type MantadDecommissionTransaction = {
  schemaVersion: typeof MANTAD_ACTIVATION_TRANSACTION_SCHEMA_VERSION
  transactionId: string
  operation: 'decommission'
  phase: 'prepared' | 'stop-dispatched' | 'process-exited'
  startedAt: string
  updatedAt: string
  activeVersion: string
  recordBefore: MantadActivationRecord
  recordAfter: MantadActivationRecord
  request: MantadManagedStopRequest | null
}

/** Released desktops drop this field. */
type MantadDecommissionDispatch = {
  phase: 'stop-dispatched' | 'process-exited'
  request: MantadManagedStopRequest
}

type MantadDecommissionJournal = Omit<MantadDecommissionTransaction, 'phase' | 'request'> & {
  phase: 'prepared'
  request: null
  dispatched?: MantadDecommissionDispatch
}

export type MantadDecommissionRecoveryPlan =
  | { action: 'confirm-decommissioned'; version: string; record: MantadActivationRecord | null }
  /** Completion or cancellation must settle a possibly delivered request. */
  | { action: 'resume-stop'; request: MantadManagedStopRequest; record: MantadActivationRecord }
  | { action: 'keep-serving'; version: string }

export function createMantadDecommissionTransaction(options: {
  transactionId: string
  recordBefore: MantadActivationRecord & { active: string }
  now: Date
}): MantadDecommissionTransaction {
  const timestamp = options.now.toISOString()
  return {
    schemaVersion: MANTAD_ACTIVATION_TRANSACTION_SCHEMA_VERSION,
    transactionId: options.transactionId,
    operation: 'decommission',
    phase: 'prepared',
    startedAt: timestamp,
    updatedAt: timestamp,
    activeVersion: options.recordBefore.active,
    recordBefore: options.recordBefore,
    recordAfter: withDeactivatedVersion(options.recordBefore),
    request: null
  }
}

export function withMantadDecommissionStopDispatched(
  transaction: MantadDecommissionTransaction,
  request: MantadManagedStopRequest,
  now: Date
): MantadDecommissionTransaction {
  return { ...transaction, phase: 'stop-dispatched', updatedAt: now.toISOString(), request }
}

export function withMantadDecommissionProcessExited(
  transaction: MantadDecommissionTransaction,
  now: Date
): MantadDecommissionTransaction {
  return { ...transaction, phase: 'process-exited', updatedAt: now.toISOString() }
}

/** Keep top-level prepared so released readers relaunch the recorded build instead of downgrading.
 * Their parser drops dispatched; their completed-stop path loses activeAppVersion protection. */
export function mantadDecommissionJournal(
  transaction: MantadDecommissionTransaction
): MantadDecommissionJournal {
  const { phase, request, ...rest } = transaction
  return phase === 'prepared' || !request
    ? { ...rest, phase: 'prepared', request: null }
    : { ...rest, phase: 'prepared', request: null, dispatched: { phase, request } }
}

export function mantadDecommissionTransactionDefect(
  transaction: MantadDecommissionTransaction
): string | null {
  if (transaction.recordBefore.active !== transaction.activeVersion) {
    return 'decommission version does not match recordBefore'
  }
  if (
    serializeMantadActivationRecord(transaction.recordAfter) !==
    serializeMantadActivationRecord(withDeactivatedVersion(transaction.recordBefore))
  ) {
    return 'recordAfter is not the deactivated recordBefore'
  }
  if (transaction.request && transaction.request.version !== transaction.activeVersion) {
    return 'stop request names another version'
  }
  return null
}

export function planMantadDecommissionRecovery(
  transaction: MantadDecommissionTransaction,
  committed: boolean
): MantadDecommissionRecoveryPlan {
  if (committed) {
    return { action: 'confirm-decommissioned', version: transaction.activeVersion, record: null }
  }
  if (transaction.phase === 'process-exited') {
    return {
      action: 'confirm-decommissioned',
      version: transaction.activeVersion,
      record: committedMantadDecommissionRecord(transaction)
    }
  }
  if (transaction.phase === 'stop-dispatched' && transaction.request) {
    return {
      action: 'resume-stop',
      request: transaction.request,
      record: committedMantadDecommissionRecord(transaction)
    }
  }
  return { action: 'keep-serving', version: transaction.activeVersion }
}

/** Preserve advisory fields alongside the journaled recordAfter. */
export function committedMantadDecommissionRecord(
  transaction: MantadDecommissionTransaction
): MantadActivationRecord {
  return withDeactivatedVersionCommitted(transaction.recordBefore)
}
