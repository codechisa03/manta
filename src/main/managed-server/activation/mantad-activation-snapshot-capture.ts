/** Capture runs only after the incumbent's confirmed exit: a live SQLite WAL is not a backup boundary. */
import { execMantadStateMutationOr } from '../host-state/mantad-state-mutation-exec'
import { mantadSnapshotsRoot } from '../host-state/mantad-snapshot-room'
import {
  captureMantadStateSnapshotCommand,
  parseMantadSnapshotCapture
} from '../host-state/mantad-state-snapshot'
import { mantadSnapshotFailureReason } from '../host-state/mantad-state-snapshot-space'
import { mantadRemoteBaseDir } from '../install/mantad-remote-windows-node'
import type { MantadActivationRecord, MantadStateSnapshot } from './mantad-activation-record'
import type { MantadActivateTransaction } from './mantad-activation-transaction'
import { mantadSnapshotPath } from './mantad-incumbent-recovery'
import type { MantadSlotOptions } from './mantad-recovery-slot'

export type MantadActivationSnapshotCapture =
  | { state: 'captured' | 'empty'; snapshot: MantadStateSnapshot | null }
  | { state: 'failed'; reason: string | null }

export async function captureMantadActivationSnapshot(
  options: MantadSlotOptions,
  transaction: Pick<MantadActivateTransaction, 'snapshot' | 'candidateVersion' | 'startedAt'>,
  recordBefore: MantadActivationRecord
): Promise<MantadActivationSnapshotCapture> {
  const { dirName } = transaction.snapshot
  const output = await execMantadStateMutationOr(
    options,
    captureMantadStateSnapshotCommand(
      options.host,
      options.userDataDir,
      mantadSnapshotPath(options, dirName),
      mantadRemoteBaseDir(options.host, options.remoteHome),
      {
        snapshotsRoot: mantadSnapshotsRoot(options),
        keep: [dirName, ...(recordBefore.snapshot ? [recordBefore.snapshot.dirName] : [])]
      }
    ),
    'FAILED'
  )
  const state = parseMantadSnapshotCapture(output)
  if (state === 'failed') {
    return { state, reason: mantadSnapshotFailureReason(output) }
  }
  return {
    state,
    snapshot:
      state === 'captured'
        ? {
            dirName,
            takenBeforeVersion: transaction.candidateVersion,
            readableByVersion: recordBefore.active,
            takenAt: transaction.startedAt
          }
        : null
  }
}
