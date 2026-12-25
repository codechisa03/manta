import type { MantadActivationRecord } from './mantad-activation-record'
import type { MantadManagedStopContext } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'
import { MANTAD_ACTIVATION_TRANSACTION_SCHEMA_VERSION } from './mantad-activation-transaction-schema'
import type { MantadCandidateProcess } from './mantad-foreground-candidate-process'
import type {
  MantadActivateTransaction,
  MantadRollbackTransaction
} from './mantad-activation-transaction'

export function createMantadActivationTransaction(options: {
  transactionId: string
  candidateVersion: string
  appVersion?: string
  recordBefore: MantadActivationRecord
  snapshotDirName: string
  now: Date
}): MantadActivateTransaction {
  const timestamp = options.now.toISOString()
  return {
    schemaVersion: MANTAD_ACTIVATION_TRANSACTION_SCHEMA_VERSION,
    transactionId: options.transactionId,
    operation: 'activate',
    phase: 'prepared',
    startedAt: timestamp,
    updatedAt: timestamp,
    candidateVersion: options.candidateVersion,
    candidateAppVersion: options.appVersion ?? null,
    recordBefore: options.recordBefore,
    recordAfter: null,
    snapshot: { dirName: options.snapshotDirName, state: 'pending' }
  }
}

/** The update hands live sessions to the next build without requesting daemon retirement. */
export function withMantadActivationStopRequest(
  transaction: MantadActivateTransaction,
  { version, runtimeId, instance }: MantadManagedStopContext,
  admissionDeadline: number
): MantadActivateTransaction {
  return {
    ...transaction,
    // Older desktops must refuse recovery instead of discarding a pending stop request.
    phase: 'stop-requested',
    stopRequest: {
      schemaVersion: 2,
      transactionId: transaction.transactionId,
      version,
      runtimeId,
      instance,
      admissionDeadline
    }
  }
}

export function withMantadActivationIncumbentStopped(
  { stopRequest: _stopRequest, ...transaction }: MantadActivateTransaction,
  now: Date
): MantadActivateTransaction {
  return {
    ...transaction,
    phase: 'incumbent-stopped',
    updatedAt: now.toISOString()
  }
}

export function withMantadActivationSnapshot(
  transaction: MantadActivateTransaction,
  state: 'captured' | 'empty',
  now: Date
): MantadActivateTransaction {
  return {
    ...transaction,
    phase: 'snapshot-captured',
    updatedAt: now.toISOString(),
    snapshot: { dirName: transaction.snapshot.dirName, state }
  }
}

export function withMantadActivationCandidateProcess(
  transaction: MantadActivateTransaction,
  candidateProcess: MantadCandidateProcess,
  now: Date
): MantadActivateTransaction {
  return { ...transaction, updatedAt: now.toISOString(), candidateProcess }
}

export function withMantadActivationCandidateReady(
  transaction: MantadActivateTransaction,
  recordAfter: MantadActivationRecord,
  now: Date
): MantadActivateTransaction {
  return {
    ...transaction,
    phase: 'candidate-ready',
    updatedAt: now.toISOString(),
    recordAfter
  }
}

export function createMantadRollbackTransaction(options: {
  transactionId: string
  incumbentVersion: string
  targetVersion: string
  recordBefore: MantadActivationRecord
  recordAfter: MantadActivationRecord
  rescueDirName: string
  now: Date
}): MantadRollbackTransaction {
  const timestamp = options.now.toISOString()
  return {
    schemaVersion: MANTAD_ACTIVATION_TRANSACTION_SCHEMA_VERSION,
    transactionId: options.transactionId,
    operation: 'rollback',
    phase: 'prepared',
    startedAt: timestamp,
    updatedAt: timestamp,
    incumbentVersion: options.incumbentVersion,
    targetVersion: options.targetVersion,
    recordBefore: options.recordBefore,
    recordAfter: options.recordAfter,
    rescue: { dirName: options.rescueDirName, state: 'pending' }
  }
}

export function withMantadRollbackPhase(
  { stopRequest: _stopRequest, ...transaction }: MantadRollbackTransaction,
  phase: 'incumbent-stopped' | 'rollback-state-restored' | 'target-ready',
  now: Date
): MantadRollbackTransaction {
  return { ...transaction, phase, updatedAt: now.toISOString() }
}

export function withMantadRollbackRescue(
  transaction: MantadRollbackTransaction,
  state: 'captured' | 'empty',
  now: Date
): MantadRollbackTransaction {
  return {
    ...transaction,
    phase: 'rescue-captured',
    updatedAt: now.toISOString(),
    rescue: { dirName: transaction.rescue.dirName, state }
  }
}
