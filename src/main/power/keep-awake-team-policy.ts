import { MANTA_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/manta-profiles/manta-cloud-team-policy'
import { isTeamFeatureBlocked } from '../manta-profiles/cloud-auth/active-team-capabilities'

export function isKeepAwakeBlockedByTeam(): boolean {
  return isTeamFeatureBlocked(MANTA_CLOUD_TEAM_POLICY_FLAGS.keepAwake)
}
