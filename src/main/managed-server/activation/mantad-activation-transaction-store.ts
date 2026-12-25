import {
  mantadActivationTransactionPath,
  parseMantadActivationTransaction,
  serializeMantadActivationTransaction,
  type MantadActivationTransaction
} from './mantad-activation-transaction'
import {
  readBoundedMantadRemoteRecord,
  writeAtomicMantadRemoteRecord
} from '../install/mantad-remote-record-file'
import type { MantadRemoteExecTarget } from '../install/mantad-remote-runtime-control'
import { currentMantadFence } from './mantad-activation-fence-scope'

const MANTAD_ACTIVATION_TRANSACTION_MAX_BYTES = 64 * 1024

type MantadActivationTransactionStoreOptions = MantadRemoteExecTarget & { remoteHome: string }

/** Only verified absence returns null; unreadable journals retain the fence. */
export async function readMantadActivationTransaction(
  options: MantadActivationTransactionStoreOptions
): Promise<MantadActivationTransaction | null> {
  const read = await readBoundedMantadRemoteRecord(
    options,
    mantadActivationTransactionPath(options.host, options.remoteHome),
    MANTAD_ACTIVATION_TRANSACTION_MAX_BYTES
  )
  const parsed = parseMantadActivationTransaction(read.state === 'present' ? read.raw : null)
  if (parsed.state === 'unreadable') {
    throw new Error(`Cannot read this host's mantad activation transaction: ${parsed.reason}`)
  }
  return parsed.state === 'ok' ? parsed.transaction : null
}

/** Stamp each write with its fence generation so release cannot delete another holder's journal. */
export function writeMantadActivationTransaction(
  options: MantadActivationTransactionStoreOptions,
  transaction: MantadActivationTransaction
): Promise<void> {
  const fenceToken = currentMantadFence()?.token
  return writeAtomicMantadRemoteRecord(
    options,
    mantadActivationTransactionPath(options.host, options.remoteHome),
    serializeMantadActivationTransaction(fenceToken ? { ...transaction, fenceToken } : transaction)
  )
}
