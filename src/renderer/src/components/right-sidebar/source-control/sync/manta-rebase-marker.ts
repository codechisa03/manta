import type {
  ContinueRebaseResult,
  GitUpstreamStatus,
  RebaseFromBaseResult
} from '../../../../../../shared/git/status/git-status-types'
import type { SourceControlWorktreeOperationState } from '../panel/use-worktree-operation-state'
import type { MantaRebaseMarker } from '../panel/worktree-operation-store'

type OperationStore = SourceControlWorktreeOperationState['operationStore']

/** Main reports the upstream tip only when Manta's own rebase integrated it; nothing else arms the marker. */
export function mantaRebaseMarkerFromResult(
  branch: string,
  result: RebaseFromBaseResult | ContinueRebaseResult
): MantaRebaseMarker | null {
  return branch && result.integratedUpstreamOid
    ? {
        branch,
        upstreamOid: result.integratedUpstreamOid,
        state: 'done',
        ...(result.headOid ? { headOid: result.headOid } : {})
      }
    : null
}

/** Store the stop a Continue/inspect reported, and arm the marker when it finished Manta's rebase. */
export function recordRebaseStopReading(
  operationStore: OperationStore,
  result: ContinueRebaseResult
): void {
  const finishedMantaRebase =
    result.branch &&
    (result.outcome === 'completed' || result.outcome === 'completed_autostash_conflict')
      ? mantaRebaseMarkerFromResult(result.branch, result)
      : null
  operationStore.setState({
    rebaseStop: result.stop
      ? {
          token: result.stop,
          ...(result.indexObservation ? { indexObservation: result.indexObservation } : {}),
          branch: result.branch ?? null,
          blocked:
            result.outcome === 'empty' || result.outcome === 'stopped' ? result.outcome : null
        }
      : null,
    rebaseStopInspectFailure: null,
    ...(finishedMantaRebase ? { mantaRebase: finishedMantaRebase } : {})
  })
}

/** Applies only to the same branch, upstream tip and old-copy count, while still diverged. */
export function mantaRebaseMarkerMatches(
  marker: MantaRebaseMarker,
  branchName: string,
  remoteStatus: GitUpstreamStatus | undefined
): boolean {
  return (
    remoteStatus !== undefined &&
    marker.branch === branchName &&
    remoteStatus.upstreamOid === marker.upstreamOid &&
    remoteStatus.ahead > 0 &&
    remoteStatus.behind > 0 &&
    (marker.behind === undefined || remoteStatus.behind === marker.behind)
  )
}

/** Collision Force Push promotion requires the exact local tip Manta's own rebase produced. */
export function mantaRebaseMarkerMatchesCollisionHead(
  marker: MantaRebaseMarker | null,
  branchName: string,
  remoteStatus: GitUpstreamStatus | undefined
): boolean {
  return (
    marker !== null &&
    marker.headOid !== undefined &&
    mantaRebaseMarkerMatches(marker, branchName, remoteStatus) &&
    remoteStatus?.headOid === marker.headOid
  )
}

/** A different upstream tip retires it at once; other mismatches only after a match was seen. */
export function mantaRebaseMarkerIsRetired(
  marker: MantaRebaseMarker,
  branchName: string,
  remoteStatus: GitUpstreamStatus | undefined
): boolean {
  // A detached HEAD (empty name) can be the paused rebase's reading from before Continue finished,
  // so it retires only a marker whose refreshed match was already seen.
  if (branchName === '') {
    return marker.state === 'active'
  }
  // Another branch retires it before upstream status catches up.
  if (branchName !== marker.branch) {
    return true
  }
  if (remoteStatus === undefined) {
    return false
  }
  if (remoteStatus.upstreamOid !== undefined && remoteStatus.upstreamOid !== marker.upstreamOid) {
    return true
  }
  return marker.state === 'active' && !mantaRebaseMarkerMatches(marker, branchName, remoteStatus)
}
