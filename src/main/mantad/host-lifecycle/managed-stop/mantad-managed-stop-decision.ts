// Exclusive hard links arbitrate stop versus cancel; cancel cannot succeed once dispatch wins.
import { linkSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { writeDurableSecureJsonFile } from '../../../../shared/secure-storage/secure-file'
import {
  MantadManagedStopDecisionSchema,
  MantadManagedStopRequestSchema,
  type MantadManagedStopDecision,
  type MantadManagedStopRequest
} from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'
import { mantadStopReceiptPath, readMantadStopReceipt } from './mantad-completed-stop-receipt'
import { hasErrorCode } from '../../../../shared/errors/errno-code'

type MantadManagedStopDecisionValue = MantadManagedStopDecision['decision']

export function readMantadManagedStopDecision(
  request: MantadManagedStopRequest
): MantadManagedStopDecisionValue | null {
  return readMantadStopReceipt(request, 'decision', MantadManagedStopDecisionSchema)?.decision ?? null
}

export function claimMantadManagedStopDecision(
  input: MantadManagedStopRequest,
  decision: MantadManagedStopDecisionValue
): MantadManagedStopDecisionValue
export function claimMantadManagedStopDecision(
  input: MantadManagedStopRequest,
  decision: MantadManagedStopDecisionValue,
  mayClaim: () => boolean
): MantadManagedStopDecisionValue | null
export function claimMantadManagedStopDecision(
  input: MantadManagedStopRequest,
  decision: MantadManagedStopDecisionValue,
  mayClaim?: () => boolean
): MantadManagedStopDecisionValue | null {
  const request = MantadManagedStopRequestSchema.parse(input)
  const path = mantadStopReceiptPath(request, 'decision')
  const staged = `${path}.${process.pid}.${randomUUID()}.staged`
  const record: MantadManagedStopDecision = {
    schemaVersion: 1,
    kind: 'mantad_managed_stop_decision',
    request,
    decision
  }
  if (!writeDurableSecureJsonFile(staged, record)) {
    rmSync(staged, { force: true })
    throw new Error('mantad_managed_stop_decision_permissions_unconfirmed')
  }
  try {
    const canClaim = mayClaim?.() ?? true
    if (canClaim) {
      try {
        linkSync(staged, path)
        return decision
      } catch (error) {
        if (!hasErrorCode(error, 'EEXIST')) {
          throw error
        }
      }
    }
    // Expiration prevents a new claim. A committed decision still owns the stop.
    const standing = readMantadManagedStopDecision(request)
    if (!standing && canClaim) {
      throw new Error('mantad_managed_stop_decision_unverifiable')
    }
    return standing
  } finally {
    try {
      rmSync(staged, { force: true })
    } catch (error) {
      console.warn('[mantad] could not remove staged managed-stop decision:', error)
    }
  }
}
