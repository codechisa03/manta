// Whether bots are on: the user's setting, unless their Manta Cloud team blocks them. Kept apart from the bot
// catalog so workspace activation and the app rail can read it without importing the catalog (which imports them).
import type { AppState } from '@/store/types'
import {
  isMantaCloudTeamFeatureBlocked,
  MANTA_CLOUD_TEAM_POLICY_FLAGS
} from '../../../shared/manta-profiles/manta-cloud-team-policy'

export function selectBotsEnabled(
  state: Pick<AppState, 'settings' | 'mantaProfileAuthStatus'>
): boolean {
  return (
    state.settings?.botsEnabled !== false &&
    !isMantaCloudTeamFeatureBlocked(state.mantaProfileAuthStatus, MANTA_CLOUD_TEAM_POLICY_FLAGS.bots)
  )
}
