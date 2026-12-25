import { MantadWindowsLaunchFailedError } from '../install/mantad-remote-launch-windows'
import { MantadLaunchReadinessError } from './mantad-active-readiness'

/** A launch that ended a run: it never became ready, or the host reported it could not start. */
export function isMantadLaunchFailure(error: unknown): error is Error {
  return (
    error instanceof MantadLaunchReadinessError || error instanceof MantadWindowsLaunchFailedError
  )
}

/** Only a readiness failure had a running mantad, whose death the next mantad will report. */
export function mantadLaunchFailureRanProcess(error: Error): boolean {
  return error instanceof MantadLaunchReadinessError
}
