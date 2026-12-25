import { MANTA_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/manta-profiles/manta-cloud-team-policy'
import { CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR } from '../../shared/speech/dictation/host-dictation-error-messages'
import { isTeamFeatureBlocked } from '../manta-profiles/cloud-auth/active-team-capabilities'

/** Blocked means audio and dictated text stay on this computer: local speech models only. */
export function isCloudVoiceBlockedByTeam(): boolean {
  return isTeamFeatureBlocked(MANTA_CLOUD_TEAM_POLICY_FLAGS.cloudVoice)
}

export function assertTeamAllowsCloudVoice(): void {
  if (isCloudVoiceBlockedByTeam()) {
    throw new Error(CLOUD_VOICE_BLOCKED_BY_TEAM_ERROR)
  }
}
