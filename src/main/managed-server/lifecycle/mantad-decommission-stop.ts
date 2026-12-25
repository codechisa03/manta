// Lost stop answers are unverifiable; only confirmed exit or cancellation releases the fence.
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import {
  cancelRemoteMantadManagedStop,
  completeRemoteMantadManagedStop,
  MantadManagedStopDispatchExpiredError
} from './mantad-managed-remote-stop'
import type { MantadSlotOptions } from '../activation/mantad-recovery-slot'
import type {
  MantadDaemonRetirementVerdict,
  MantadManagedStopRequest
} from '../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'
import { errorMessage } from '../../../shared/errors/error-message'

type MantadDecommissionStopSettlement =
  | { state: 'exited'; retirement: MantadDaemonRetirementVerdict }
  /** Confirmed cancellation leaves the incumbent serving. */
  | { state: 'withdrawn'; verdict: 'live' | 'unverifiable'; reason: string }
  /** Stop underway or unconfirmed; retain the fence. */
  | { state: 'unsettled'; verdict: 'live' | 'unverifiable'; reason: string }

export async function settleMantadDecommissionStop(
  options: MantadSlotOptions,
  request: MantadManagedStopRequest,
  stillFenced?: () => boolean
): Promise<MantadDecommissionStopSettlement> {
  let verdict: 'live' | 'unverifiable'
  let reason: string
  try {
    const completion = await completeRemoteMantadManagedStop(options, request, stillFenced)
    if (completion.verdict === 'exited') {
      // A completion without a recorded outcome proves exit but not retirement.
      return { state: 'exited', retirement: completion.retirement ?? 'unverifiable' }
    }
    verdict = completion.verdict
    reason = `mantad ${request.version} did not exit (${completion.verdict}).`
  } catch (error) {
    if (error instanceof MantadManagedStopDispatchExpiredError) {
      return { state: 'withdrawn', verdict: 'unverifiable', reason: error.message }
    }
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    verdict = 'unverifiable'
    reason = `The host gave no verifiable stop verdict: ${errorMessage(error)}`
  }
  try {
    const cancellation = await cancelRemoteMantadManagedStop(options, request)
    if (cancellation.outcome === 'canceled') {
      return {
        state: 'withdrawn',
        verdict,
        reason: `${reason} The stop request was withdrawn; mantad keeps serving.`
      }
    }
    return {
      state: 'unsettled',
      verdict: 'live',
      reason: `${reason} mantad already acted on the request and is still stopping.`
    }
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return {
      state: 'unsettled',
      verdict: 'unverifiable',
      reason: `${reason} Withdrawing the request gave no verifiable answer: ${errorMessage(error)}`
    }
  }
}

/** Completion can publish. Recovery first arbitrates with the listener over an unclaimed intent. */
export async function recoverFencedMantadStop(
  options: MantadSlotOptions,
  request: MantadManagedStopRequest
): Promise<MantadDecommissionStopSettlement> {
  const cancellation = await cancelRemoteMantadManagedStop(options, request)
  return cancellation.outcome === 'canceled'
    ? { state: 'withdrawn', verdict: 'live', reason: 'The unclaimed stop was withdrawn.' }
    : settleMantadDecommissionStop(options, request)
}
