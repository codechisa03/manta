import { ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type {
  MantaCloudSignInProgress,
  MantaProfileAuthStatus,
  MantaProfileListResult
} from '../../../shared/manta-profiles/manta-profiles'
import { getMantaProfileListState } from '../../manta-profiles/profile-index-store'
import { isMultiProfileUiEnabled } from '../../manta-profiles/profile-ui-scope'
import type { MantaAccountService } from '../../manta-profiles/manta-account-service'
import { onMantaCloudSessionInvalidated } from '../../manta-profiles/cloud-session/profile-cloud-session-invalidation'
import {
  broadcastMantaProfileAuthStatusChanged,
  broadcastMantaProfileSignInProgressChanged,
  broadcastTeamPolicyChanges
} from './manta-profile-auth-status-broadcast'
import {
  getMantaCloudSignInProgress,
  onMantaCloudSignInProgressChanged
} from '../../manta-profiles/cloud-auth/profile-cloud-sign-in-progress'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import type { RegisterMantaProfileHandlersOptions } from './manta-profile-action-handlers'

const MANTA_PROFILE_ACTION_IPC_CHANNELS = [
  'mantaProfiles:createLocal',
  'mantaProfiles:switch',
  'mantaProfiles:transferProject',
  'mantaProfiles:findProjectProfiles',
  'mantaProfiles:connectCurrent',
  'mantaProfiles:cancelSignIn',
  'mantaProfiles:createCloudLinked',
  'mantaProfiles:refreshAuth',
  'mantaProfiles:signOutCurrent',
  'mantaProfiles:selectOrg',
  'mantaProfiles:openCloudConsole'
] as const

const MANTA_PROFILE_ACCOUNT_DELETION_IPC_CHANNELS = [
  'mantaProfiles:accountDeletionPreview',
  'mantaProfiles:accountDeletionStart'
] as const

export function registerMantaProfileHandlers(
  store: Store,
  mantaAccount: MantaAccountService,
  options: RegisterMantaProfileHandlersOptions = {}
): void {
  ipcMain.handle('mantaProfiles:list', (): MantaProfileListResult => ({
    ...getMantaProfileListState(),
    multiProfileUi: isMultiProfileUiEnabled()
  }))

  ipcMain.handle('mantaProfiles:authStatus', (): MantaProfileAuthStatus =>
    mantaAccount.getAuthStatus()
  )

  ipcMain.handle('mantaProfiles:signInProgress', (): MantaCloudSignInProgress | null =>
    getMantaCloudSignInProgress()
  )

  // Push background invalidation; re-entering onAuthMutation would loop into the relay coordinator that just failed.
  onMantaCloudSessionInvalidated(broadcastMantaProfileAuthStatusChanged)
  broadcastTeamPolicyChanges()
  onMantaCloudSignInProgressChanged(broadcastMantaProfileSignInProgressChanged)

  registerLazyIpcHandleGroup(MANTA_PROFILE_ACTION_IPC_CHANNELS, async (ipc) => {
    const { registerMantaProfileActionHandlers } = await import('./manta-profile-action-handlers')
    registerMantaProfileActionHandlers(store, mantaAccount, options, ipc)
  })

  registerLazyIpcHandleGroup(MANTA_PROFILE_ACCOUNT_DELETION_IPC_CHANNELS, async (ipc) => {
    const { registerMantaProfileAccountDeletionHandlers } =
      await import('./manta-profile-account-deletion-handlers')
    registerMantaProfileAccountDeletionHandlers(mantaAccount, ipc)
  })
}
