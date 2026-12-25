// Whether phones signed in to this Manta account may open its computers: Manta Cloud's per-account
// switch, read from the signed-in session. Off, signed out or before the session loads: nothing runs.
import { MANTA_CLOUD_PHONE_SIGN_IN_FLAG } from '../../shared/manta-profiles/manta-cloud-capabilities'
import { isActiveCloudFlagOn } from '../manta-profiles/cloud-auth/active-team-capabilities'

export function phoneSignInOn(): boolean {
  return isActiveCloudFlagOn(MANTA_CLOUD_PHONE_SIGN_IN_FLAG)
}
