/** Which census an activation may plan on, and when it asks the candidate which daemons are alive. */
import type { MantadDeployOptions } from '../install/mantad-remote-deploy'
import type { MantadActivationRecord } from './mantad-activation-record'
import { planMantadUpdate, type MantadUpdateForce } from './mantad-update-plan'
import {
  isAnsweredMantadTerminalCensus,
  type MantadTerminalCensus,
  UNVERIFIABLE_MANTAD_TERMINAL_CENSUS
} from '../../../shared/remote-runtime/mantad-lifecycle/mantad-terminal-census'
import {
  censusNeedsHostDaemonProtocols,
  CURRENT_MANTAD_DAEMON_PROTOCOL
} from './mantad-daemon-protocol-crossing'

export type MantadUpdatePlan = ReturnType<typeof planMantadUpdate>

export function countedLockedRecord(
  options: Pick<MantadDeployOptions, 'censusRecord'>,
  record: MantadActivationRecord
): boolean {
  const counted = options.censusRecord
  return (
    !counted || (counted.active === record.active && counted.activatedAt === record.activatedAt)
  )
}

/** A census of another incumbent cannot authorize stopping this one. */
export function censusForLockedRecord(
  options: Pick<MantadDeployOptions, 'censusRecord' | 'census'>,
  record: MantadActivationRecord
): MantadTerminalCensus {
  return countedLockedRecord(options, record) ? options.census : UNVERIFIABLE_MANTAD_TERMINAL_CENSUS
}

/** Old hosts cannot name mixed generations, nor a dead daemon count sessions; the candidate can. */
export function asksCandidateForLiveDaemons(
  census: MantadTerminalCensus,
  force: MantadUpdateForce | undefined
): boolean {
  // Only full force probes an uncounted census: a failed probe must not mark a deferred host incompatible.
  return (
    censusNeedsHostDaemonProtocols(census) ||
    // A stopped incumbent leaves only daemons to rule out, and only the candidate can (#52171).
    census.incumbentStopped === true ||
    (force === true && census.liveSessions === null && isAnsweredMantadTerminalCensus(census))
  )
}

/** Whether a deferral may still clear once the candidate names the live daemons. */
export function awaitsCandidateDaemonProbe(
  census: MantadTerminalCensus,
  plan: MantadUpdatePlan,
  asksCandidate: boolean
): boolean {
  return (
    asksCandidate &&
    plan.action === 'defer' &&
    (plan.code === 'mantad_update_daemon_protocol_unverifiable' || census.incumbentStopped === true)
  )
}

export function mantadUpdatePlanner(
  record: MantadActivationRecord,
  candidateVersion: string,
  force: MantadUpdateForce | undefined
): (census: MantadTerminalCensus, hostDaemonProtocols?: readonly number[]) => MantadUpdatePlan {
  return (census, hostDaemonProtocols) =>
    planMantadUpdate({
      record,
      candidateVersion,
      census,
      candidateDaemonProtocol: CURRENT_MANTAD_DAEMON_PROTOCOL,
      ...(hostDaemonProtocols ? { hostDaemonProtocols } : {}),
      ...(force !== undefined ? { force } : {})
    })
}
