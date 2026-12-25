import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isMantaCloudTeamFeatureBlocked,
  type MantaCloudTeamFeatureFlag
} from '../../../shared/manta-profiles/manta-cloud-team-policy'

export function useMantaTeamFeatureBlocked(flag: MantaCloudTeamFeatureFlag): boolean {
  return useAppStoreKey('mantaProfileAuthStatus', (mantaProfileAuthStatus) =>
    isMantaCloudTeamFeatureBlocked(mantaProfileAuthStatus, flag)
  )
}
