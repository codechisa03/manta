// Unreadable activation records must fail closed; treating them as absent could overwrite a live install and its rollback target.
import type { MantadHostTransport } from '../install/mantad-host-transport'
import { RELAY_REMOTE_DIR } from '../install/remote-install-root'
import {
  MANTAD_ACTIVATION_FILENAME,
  emptyMantadActivationRecord,
  parseMantadActivationRecord,
  parseMantadActivationRecordStrict,
  serializeMantadActivationRecord,
  type MantadActivationReadResult,
  type MantadActivationRecord
} from './mantad-activation-record'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  readBoundedMantadRemoteRecord,
  writeAtomicMantadRemoteRecord
} from '../install/mantad-remote-record-file'

const MANTAD_ACTIVATION_RECORD_MAX_BYTES = 64 * 1024

type ActivationRecordTarget = {
  conn: MantadHostTransport
  host: RemoteHostPlatform
  remoteHome: string
  signal?: AbortSignal
}

export function mantadActivationPath(host: RemoteHostPlatform, remoteHome: string): string {
  return joinRemotePath(host, remoteHome, RELAY_REMOTE_DIR, MANTAD_ACTIVATION_FILENAME)
}

async function readActivationRecordState(
  options: ActivationRecordTarget
): Promise<MantadActivationReadResult> {
  const read = await readBoundedMantadRemoteRecord(
    options,
    mantadActivationPath(options.host, options.remoteHome),
    MANTAD_ACTIVATION_RECORD_MAX_BYTES
  )
  return read.state === 'absent' ? read : parseMantadActivationRecord(read.raw)
}

export async function readMantadActivationRecord(
  options: ActivationRecordTarget
): Promise<MantadActivationRecord> {
  const parsed = await readActivationRecordState(options)
  if (parsed.state === 'ok') {
    return parsed.record
  }
  if (parsed.state === 'unreadable') {
    throw new Error(`Cannot read this host's mantad activation record: ${parsed.reason}`)
  }
  return emptyMantadActivationRecord()
}

/** For a supervisor boot: only a missing file or an explicit null means nothing is active. */
export async function readMantadActivationRecordStrict(
  options: ActivationRecordTarget
): Promise<MantadActivationRecord> {
  const path = mantadActivationPath(options.host, options.remoteHome)
  const read = await readBoundedMantadRemoteRecord(options, path, MANTAD_ACTIVATION_RECORD_MAX_BYTES)
  if (read.state === 'absent') {
    return emptyMantadActivationRecord()
  }
  const parsed = parseMantadActivationRecordStrict(read.raw)
  if (parsed.state !== 'ok') {
    throw new Error(
      `The activation record at ${path} is malformed (${parsed.state === 'absent' ? 'empty' : parsed.reason}).`
    )
  }
  return parsed.record
}

/** Refuse replacement of unreadable records, including schemas written by newer clients. */
export async function writeMantadActivationRecord(
  options: ActivationRecordTarget,
  record: MantadActivationRecord
): Promise<void> {
  const existing = await readActivationRecordState(options)
  if (existing.state === 'unreadable') {
    throw new Error(`Refusing to overwrite this host's mantad activation record: ${existing.reason}`)
  }
  await writeAtomicMantadRemoteRecord(
    options,
    mantadActivationPath(options.host, options.remoteHome),
    serializeMantadActivationRecord(record)
  )
}
