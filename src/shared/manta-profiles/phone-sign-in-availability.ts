import { MANTA_CLOUD_PHONE_SIGN_IN_FLAG } from './manta-cloud-capabilities'
import {
  isMantaCloudTeamFeatureBlocked,
  MANTA_CLOUD_TEAM_POLICY_FLAGS
} from './manta-cloud-team-policy'
import type { MantaProfileAuthStatus } from './manta-profiles'

/** UI only: whether phones signed in to this account can open this computer. */
export function canPhonesSignInToOpen(auth: MantaProfileAuthStatus | null): boolean {
  return (
    auth?.state === 'connected' &&
    auth.capabilities?.flags[MANTA_CLOUD_PHONE_SIGN_IN_FLAG] === true &&
    !isMantaCloudTeamFeatureBlocked(auth, MANTA_CLOUD_TEAM_POLICY_FLAGS.mobileRelay)
  )
}
