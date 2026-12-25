/** Unchanged state makes restoring the snapshot a no-op, so rollback is one atomic record write. Any doubt keeps record and snapshot. */
import { execMantadRemote } from '../install/mantad-remote-runtime-control'
import { mantadRemoteBaseDir } from '../install/mantad-remote-windows-node'
import {
  compareMantadStateSnapshotCommand,
  mantadSnapshotIsUnchanged
} from '../host-state/mantad-state-snapshot'
import { MANTAD_RECOVERY_CHANGED_STATE_CODE } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import { errorMessage } from '../../../shared/errors/error-message'
import { withMantadActivationLock } from './mantad-activation-lock'
import { withRolledBackVersion, type MantadActivationRecord } from './mantad-activation-record'
import {
  readMantadActivationRecordStrict,
  writeMantadActivationRecord
} from './mantad-activation-record-store'
import { readMantadActivationTransaction } from './mantad-activation-transaction-store'
import {
  initialMantadActivationAdmissionCommand,
  parseInitialMantadActivationAdmission
} from './mantad-initial-activation-admission'
import { mantadSnapshotPath } from './mantad-incumbent-recovery'
import type { MantadSlotOptions } from './mantad-recovery-slot'

export type MantadUnchangedStateRollback =
  | { outcome: 'rolled-back'; record: MantadActivationRecord }
  /** `retry` marks a refusal another run or a later boot may clear by itself. */
  | { outcome: 'refused'; code: string; retry: boolean; reason: string }

export async function rollBackUnchangedMantadActivation(
  options: MantadSlotOptions,
  input: {
    /** The unusable active slot; a record that moved on is not this caller's to roll back. */
    activeVersion: string
    /** Proves the exact predecessor and names a slot dir whose runtime can run the owner probe. */
    provePredecessor: (
      record: MantadActivationRecord
    ) => Promise<{ runtimeDir: string } | { refusal: string }>
    now?: () => Date
  }
): Promise<MantadUnchangedStateRollback> {
  const refuse = (code: string, reason: string, retry = false): MantadUnchangedStateRollback => ({
    outcome: 'refused',
    code,
    retry,
    reason
  })
  try {
    return await withMantadActivationLock<MantadUnchangedStateRollback>(
      options,
      async () => {
        if (await readMantadActivationTransaction(options)) {
          return refuse(
            'mantad_boot_rollback_transaction_pending',
            'An interrupted activation must be reconciled first.',
            true
          )
        }
        const record = await readMantadActivationRecordStrict(options)
        if (record.active !== input.activeVersion) {
          return refuse(
            'mantad_boot_rollback_record_changed',
            'Another run changed the activation record.',
            true
          )
        }
        if (!record.snapshot) {
          return refuse(
            'mantad_boot_rollback_snapshot_missing',
            'The activation record names no pre-activation snapshot.'
          )
        }
        const predecessor = await input.provePredecessor(record)
        if ('refusal' in predecessor) {
          return refuse('mantad_boot_rollback_no_safe_predecessor', predecessor.refusal)
        }
        const owner = parseInitialMantadActivationAdmission(
          await execMantadRemote(
            options,
            initialMantadActivationAdmissionCommand(
              options.host,
              options.userDataDir,
              predecessor.runtimeDir,
              options.nodePath
            )
          )
        )
        if (owner.decision !== 'proceed') {
          return refuse(owner.code, owner.reason, true)
        }
        const snapshotDir = mantadSnapshotPath(options, record.snapshot.dirName)
        const comparison = await execMantadRemote(
          options,
          compareMantadStateSnapshotCommand(
            options.host,
            options.userDataDir,
            snapshotDir,
            mantadRemoteBaseDir(options.host, options.remoteHome)
          )
        ).catch(() => '')
        if (!mantadSnapshotIsUnchanged(comparison)) {
          return refuse(
            MANTAD_RECOVERY_CHANGED_STATE_CODE,
            `Profile state changed since the snapshot at ${snapshotDir} (or the comparison ` +
              'could not be made), so the previous build was not started against it. The ' +
              'snapshot is retained.'
          )
        }
        const rolledBack = withRolledBackVersion(record, (input.now ?? (() => new Date()))())
        await writeMantadActivationRecord(options, rolledBack)
        return { outcome: 'rolled-back', record: rolledBack }
      },
      () =>
        refuse('mantad_boot_rollback_fence_held', 'Another run holds the activation fence.', true)
    )
  } catch (error) {
    return refuse(
      'mantad_boot_rollback_unverifiable',
      `The rollback preconditions could not be verified: ${errorMessage(error)}`
    )
  }
}
