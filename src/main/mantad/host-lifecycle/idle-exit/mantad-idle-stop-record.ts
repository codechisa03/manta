// Consume clean idle-stop evidence once; discard failed stops so later crashes cannot inherit it.
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { readNodeFileSyncWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { writeDurableSecureJsonFile } from '../../../../shared/secure-storage/secure-file'
import {
  MANTAD_IDLE_STOP_RECORD_FILENAME,
  MantadIdleStopRecordSchema,
  type MantadIdleStopRecord
} from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-idle-exit'
import type { MantadIdleExitEvidence } from './mantad-idle-exit-monitor'
import { isFileMissing } from '../../../../shared/errors/errno-code'

const RECORD_MAX_BYTES = 16 * 1024

export function mantadIdleStopRecordPath(userDataPath: string): string {
  return join(userDataPath, MANTAD_IDLE_STOP_RECORD_FILENAME)
}

export function writeMantadIdleStopRecord(
  userDataPath: string,
  evidence: MantadIdleExitEvidence,
  version: string
): void {
  const record: MantadIdleStopRecord = {
    schemaVersion: 1,
    kind: 'mantad_idle_stop',
    pid: process.pid,
    version,
    quietSince: new Date(evidence.quietSince).toISOString(),
    stoppedAt: new Date(evidence.stoppedAt).toISOString(),
    idleTimeoutMs: evidence.timeoutMs
  }
  if (!writeDurableSecureJsonFile(mantadIdleStopRecordPath(userDataPath), record)) {
    throw new Error('mantad_idle_stop_record_permissions_unconfirmed')
  }
}

export function consumeMantadIdleStopRecord(userDataPath: string): MantadIdleStopRecord | null {
  const path = mantadIdleStopRecordPath(userDataPath)
  let record: MantadIdleStopRecord | null = null
  try {
    const raw = readNodeFileSyncWithinLimit(path, RECORD_MAX_BYTES).buffer.toString('utf8')
    record = MantadIdleStopRecordSchema.parse(JSON.parse(raw))
  } catch (error) {
    if (isFileMissing(error)) {
      return null
    }
    console.error('[mantad] ignoring an unreadable idle-stop record:', error)
  }
  rmSync(path, { force: true })
  return record
}

export function discardMantadIdleStopRecord(userDataPath: string): void {
  rmSync(mantadIdleStopRecordPath(userDataPath), { force: true })
}
