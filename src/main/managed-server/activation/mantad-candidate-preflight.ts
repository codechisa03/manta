import { errorMessage } from '../../../shared/errors/error-message'
import {
  MantadPreflightUnansweredError,
  preflightInstalledMantad
} from '../install/mantad-remote-preflight'

type MantadCandidatePreflightFailure = {
  // A failed preflight is remembered as host incompatibility; an unanswered one is retried next connect.
  code: 'mantad_candidate_preflight_failed' | 'mantad_candidate_preflight_unanswered'
  failure: string
}

/** Preflight before any stop; asked to, the candidate also names the daemon generations under the served data root. */
export async function preflightMantadCandidate(
  options: Omit<Parameters<typeof preflightInstalledMantad>[0], 'probeDaemonsUnder'> & {
    userDataDir: string
  },
  probeDaemons: boolean
): Promise<
  { hostDaemonProtocols: readonly number[] | undefined } | MantadCandidatePreflightFailure
> {
  try {
    const answer = await preflightInstalledMantad({
      ...options,
      ...(probeDaemons ? { probeDaemonsUnder: options.userDataDir } : {})
    })
    return { hostDaemonProtocols: answer.liveDaemonProtocols ?? undefined }
  } catch (error) {
    options.signal?.throwIfAborted()
    return {
      code:
        error instanceof MantadPreflightUnansweredError
          ? 'mantad_candidate_preflight_unanswered'
          : 'mantad_candidate_preflight_failed',
      failure: `Candidate profile preflight failed; the incumbent was not stopped: ${errorMessage(error)}`
    }
  }
}
