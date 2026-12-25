import { useEffect } from 'react'
import type { GitUpstreamStatus } from '../../../../../../shared/git/status/git-status-types'
import type { SourceControlWorktreeOperationState } from '../panel/use-worktree-operation-state'
import type { MantaRebaseMarker } from '../panel/worktree-operation-store'
import { mantaRebaseMarkerIsRetired, mantaRebaseMarkerMatches } from './manta-rebase-marker'

/** After Manta's own rebase, hide Pull/Sync/FF/Push while the branch still diverges from the same tip. */
export function useMantaRebaseMarker({
  branchName,
  operationStore,
  mantaRebase,
  remoteStatus
}: {
  branchName: string
  operationStore: SourceControlWorktreeOperationState['operationStore']
  mantaRebase: MantaRebaseMarker | null
  remoteStatus: GitUpstreamStatus | undefined
}): boolean {
  const applies =
    mantaRebase !== null && mantaRebaseMarkerMatches(mantaRebase, branchName, remoteStatus)
  const retired =
    mantaRebase !== null && mantaRebaseMarkerIsRetired(mantaRebase, branchName, remoteStatus)
  // Readings right after the rebase are still pre-rebase ones; only a seen match arms mismatch retirement.
  const promote = applies && mantaRebase?.state === 'done'
  const matchedBehind = remoteStatus?.behind
  useEffect(() => {
    const current = operationStore.getState().mantaRebase
    if (retired) {
      operationStore.setState({ mantaRebase: null })
    } else if (promote && current) {
      operationStore.setState({
        mantaRebase: { ...current, state: 'active', behind: matchedBehind }
      })
    }
  }, [matchedBehind, operationStore, promote, retired])
  return applies && !retired
}
