import { lstatSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { z } from 'zod'
import {
  readNodeFileSyncWithinLimit,
  readNodeFileWithinLimit
} from '../../../../shared/file-content/node-bounded-file-reader'
import { writeDurableSecureJsonFile } from '../../../../shared/secure-storage/secure-file'
import {
  MANTAD_STOP_RECEIPTS_DIRNAME,
  MantadCompletedStopReceiptSchema,
  MantadManagedStopDecisionSchema,
  MantadManagedStopRequestSchema,
  MantadDaemonRetirementRecordSchema,
  mantadManagedStopRequestKey,
  type MantadCompletedStopReceipt,
  type MantadDaemonRetirementRecord,
  type MantadManagedStopDecision,
  type MantadManagedStopRequest
} from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'
import { isFileMissing } from '../../../../shared/errors/errno-code'

const RECEIPT_MAX_BYTES = 64 * 1024

type ReceiptKind = 'completed' | 'retirement' | 'decision'

export function mantadStopReceiptPath(request: MantadManagedStopRequest, kind: ReceiptKind): string {
  const { transactionId, instance } = MantadManagedStopRequestSchema.parse(request)
  const suffix = kind === 'completed' ? '' : `.${kind}`
  return join(
    dirname(instance.lockPath),
    MANTAD_STOP_RECEIPTS_DIRNAME,
    `${transactionId}${suffix}.json`
  )
}

/** Absent returns null; mismatched request receipts throw. */
export function readMantadStopReceipt<T extends { request: MantadManagedStopRequest }>(
  request: MantadManagedStopRequest,
  kind: ReceiptKind,
  schema: z.ZodType<T>
): T | null {
  const path = mantadStopReceiptPath(request, kind)
  try {
    if (!lstatSync(path).isFile()) {
      throw new Error('mantad_stop_receipt_unverifiable')
    }
  } catch (error) {
    if (isFileMissing(error)) {
      return null
    }
    throw error
  }
  return parseReceipt(request, schema, readNodeFileSyncWithinLimit(path, RECEIPT_MAX_BYTES).buffer)
}

export async function pollMantadStopDecision(
  request: MantadManagedStopRequest
): Promise<MantadManagedStopDecision['decision'] | null> {
  const path = mantadStopReceiptPath(request, 'decision')
  try {
    if (!(await lstat(path)).isFile()) {
      throw new Error('mantad_stop_receipt_unverifiable')
    }
    const { buffer } = await readNodeFileWithinLimit(path, RECEIPT_MAX_BYTES, {
      regularFileOnly: true
    })
    return parseReceipt(request, MantadManagedStopDecisionSchema, buffer).decision
  } catch (error) {
    if (isFileMissing(error)) {
      return null
    }
    throw error
  }
}

function parseReceipt<T extends { request: MantadManagedStopRequest }>(
  request: MantadManagedStopRequest,
  schema: z.ZodType<T>,
  buffer: Buffer
): T {
  const receipt = schema.parse(JSON.parse(buffer.toString('utf8')))
  if (mantadManagedStopRequestKey(receipt.request) !== mantadManagedStopRequestKey(request)) {
    throw new Error('mantad_stop_receipt_mismatch')
  }
  return receipt
}

function writeReceipt(request: MantadManagedStopRequest, kind: ReceiptKind, receipt: unknown): void {
  if (!writeDurableSecureJsonFile(mantadStopReceiptPath(request, kind), receipt)) {
    throw new Error('mantad_stop_receipt_permissions_unconfirmed')
  }
}

export function readMantadCompletedStopReceipt(
  request: MantadManagedStopRequest
): MantadCompletedStopReceipt | null {
  return readMantadStopReceipt(request, 'completed', MantadCompletedStopReceiptSchema)
}

/** Persist only after proven exit and fsync even existing receipts.
 * Missing retirement records remain unverifiable. */
export function persistMantadCompletedStopReceipt(
  request: MantadManagedStopRequest,
  exitedAt: Date
): MantadCompletedStopReceipt {
  const parsed = MantadManagedStopRequestSchema.parse(request)
  const retirement = parsed.retireIdleDaemon
    ? (readMantadDaemonRetirementRecord(parsed)?.retirement ?? 'unverifiable')
    : undefined
  const receipt = readMantadCompletedStopReceipt(parsed) ?? {
    schemaVersion: 1 as const,
    kind: 'mantad_managed_stop_completed' as const,
    request: parsed,
    exitedAt: exitedAt.toISOString(),
    ...(retirement ? { retirement } : {})
  }
  writeReceipt(parsed, 'completed', receipt)
  return receipt
}

export function readMantadDaemonRetirementRecord(
  request: MantadManagedStopRequest
): MantadDaemonRetirementRecord | null {
  return readMantadStopReceipt(request, 'retirement', MantadDaemonRetirementRecordSchema)
}

export function persistMantadDaemonRetirementRecord(
  request: MantadManagedStopRequest,
  outcome: Pick<MantadDaemonRetirementRecord, 'retirement' | 'liveSessions' | 'reason'>
): void {
  writeReceipt(request, 'retirement', {
    schemaVersion: 1,
    kind: 'mantad_managed_stop_retirement',
    request: MantadManagedStopRequestSchema.parse(request),
    // Name fields explicitly; extra in-process fields would fail the strict schema.
    retirement: outcome.retirement,
    liveSessions: outcome.liveSessions,
    reason: outcome.reason
  })
}
