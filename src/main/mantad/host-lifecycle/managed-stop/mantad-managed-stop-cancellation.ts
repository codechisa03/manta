import { rmSync } from 'node:fs'
import type {
  MantadManagedStopCancellation,
  MantadManagedStopRequest
} from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'
import { claimMantadManagedStopDecision } from './mantad-managed-stop-decision'
import {
  mantadManagedStopRequestPath,
  readMantadManagedStopRequest
} from './mantad-managed-stop-request'

/** Dispatched stops cannot be canceled; their completion verdict remains authoritative. */
export function cancelMantadManagedStop(
  request: MantadManagedStopRequest,
  standingCancellation: 'canceled' | null = null
): MantadManagedStopCancellation['outcome'] {
  const outcome = standingCancellation ?? claimMantadManagedStopDecision(request, 'canceled')
  if (outcome === 'canceled') {
    withdrawMantadManagedStopRequest(request)
  }
  return outcome
}

export function withdrawMantadManagedStopRequest(request: MantadManagedStopRequest): void {
  const path = mantadManagedStopRequestPath(request.instance)
  try {
    if (readMantadManagedStopRequest(path).transactionId === request.transactionId) {
      rmSync(path, { force: true })
    }
  } catch {
    // The persisted decision fences this transaction even if its request is gone.
  }
}
