import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { PreloadApi } from '../../api-types'
import {
  MANTA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL,
  MANTA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL
} from '../../../shared/manta-profiles/manta-profile-channels'
import type {
  MantaCloudSignInProgress,
  MantaProfileListResult,
  SwitchMantaProfileResult,
  TransferMantaProfileProjectResult
} from '../../../shared/manta-profiles/manta-profiles'
import { prepareAndInvokeAppRestart } from '../../renderer/restart/renderer-restart-wiring'
import { awaitBeforeUnloadCheckpoint } from '../../renderer/renderer-runtime'

export const mantaProfilesApi = {
  initialManagedDevice: process.argv.includes('--manta-managed-device'),
  list: () => ipcRenderer.invoke('mantaProfiles:list'),
  authStatus: () => ipcRenderer.invoke('mantaProfiles:authStatus'),
  onAuthStatusChanged: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    return subscribeToIpc(MANTA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL, listener)
  },
  onSignInProgressChanged: (
    callback: (progress: MantaCloudSignInProgress | null) => void
  ): (() => void) => {
    const listener = (_event: unknown, progress: MantaCloudSignInProgress | null): void =>
      callback(progress)
    return subscribeToIpc(MANTA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL, listener)
  },
  createLocal: (args) => ipcRenderer.invoke('mantaProfiles:createLocal', args),
  createCloudLinked: (args) => ipcRenderer.invoke('mantaProfiles:createCloudLinked', args),
  switchProfile: (args) =>
    prepareAndInvokeAppRestart(
      window,
      (): Promise<SwitchMantaProfileResult> => ipcRenderer.invoke('mantaProfiles:switch', args),
      awaitBeforeUnloadCheckpoint,
      (result) => result.status !== 'already-active'
    ),
  transferProject: async (args) => {
    const invoke = (): Promise<TransferMantaProfileProjectResult> =>
      ipcRenderer.invoke('mantaProfiles:transferProject', args)
    if (args.mode !== 'move') {
      return invoke()
    }
    const current: MantaProfileListResult = await ipcRenderer.invoke('mantaProfiles:list')
    if (args.sourceProfileId !== current.activeProfileId) {
      return invoke()
    }
    return prepareAndInvokeAppRestart(
      window,
      invoke,
      awaitBeforeUnloadCheckpoint,
      (result) => result.status === 'transferred' && result.appExit !== undefined
    )
  },
  findProjectProfiles: (args) => ipcRenderer.invoke('mantaProfiles:findProjectProfiles', args),
  connectCurrent: () => ipcRenderer.invoke('mantaProfiles:connectCurrent'),
  signInProgress: () => ipcRenderer.invoke('mantaProfiles:signInProgress'),
  cancelSignIn: () => ipcRenderer.invoke('mantaProfiles:cancelSignIn'),
  refreshAuth: () => ipcRenderer.invoke('mantaProfiles:refreshAuth'),
  signOutCurrent: (args) => ipcRenderer.invoke('mantaProfiles:signOutCurrent', args),
  selectOrg: (args) => ipcRenderer.invoke('mantaProfiles:selectOrg', args),
  openCloudConsole: (args) => ipcRenderer.invoke('mantaProfiles:openCloudConsole', args),
  accountDeletionPreview: () => ipcRenderer.invoke('mantaProfiles:accountDeletionPreview'),
  accountDeletionStart: (args) => ipcRenderer.invoke('mantaProfiles:accountDeletionStart', args)
} satisfies PreloadApi['mantaProfiles']
