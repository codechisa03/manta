import type { StateCreator } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { hostCopyCodeText } from '@/lib/host-copy/host-copy-text'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type {
  ConnectCurrentMantaProfileResult,
  CreateCloudLinkedMantaProfileResult,
  RefreshCurrentMantaProfileAuthResult,
  SelectMantaProfileOrgResult,
  SignOutCurrentMantaProfileResult
} from '../../../../../shared/manta-profiles/manta-profiles'
import type { AppState } from '../../types'
import { SIGN_IN_FAILED_TOAST_ID } from './manta-sign-in-failed-toast-id'

function showSignInFailedToast(description: string): void {
  toast.error(
    translate('auto.store.slices.manta.profiles.33290e88ed', 'Failed to connect profile'),
    {
      id: SIGN_IN_FAILED_TOAST_ID,
      // Why: it lands while the person is still in the browser, so it waits for them.
      duration: Infinity,
      description
    }
  )
}

export type MantaProfilesAuthActions = {
  createCloudLinkedMantaProfile: (args: {
    orgId?: string
    name?: string
  }) => Promise<CreateCloudLinkedMantaProfileResult | null>
  connectCurrentMantaProfile: () => Promise<ConnectCurrentMantaProfileResult | null>
  refreshCurrentMantaProfileAuth: () => Promise<RefreshCurrentMantaProfileAuthResult | null>
  signOutCurrentMantaProfile: (options?: {
    suppressSuccessToast?: boolean
    /** Leaves any other linked account signed in. */
    expectedUserId?: string
  }) => Promise<SignOutCurrentMantaProfileResult | null>
  selectMantaProfileOrg: (orgId: string) => Promise<SelectMantaProfileOrgResult | null>
}

export const createMantaProfilesAuthActions: StateCreator<
  AppState,
  [],
  [],
  MantaProfilesAuthActions
> = (set, get) => {
  let nextConnectAttempt = 0
  let appliedConnectAttempt = 0

  return {
    createCloudLinkedMantaProfile: async (args) => {
      try {
        const result = await window.api.mantaProfiles.createCloudLinked(args)
        set({
          mantaProfileAuthStatus: result.auth,
          ...(result.status === 'created'
            ? {
                activeMantaProfileId: result.activeProfileId,
                mantaProfiles: result.profiles
              }
            : {})
        })
        if (result.status === 'created') {
          toast.success(
            translate('auto.store.slices.manta.profiles.319d7cf39b', 'Cloud profile created')
          )
        } else if (result.status === 'reconnect-required') {
          toast.error(
            translate('auto.store.slices.manta.profiles.d6e764e7db', 'Reconnect this profile')
          )
        } else if (result.status === 'failed') {
          toast.error(
            translate(
              'auto.store.slices.manta.profiles.f0c9e11a6d',
              'Failed to create cloud profile'
            ),
            { description: result.error }
          )
          // A profile whose local setup failed is still saved, so list it.
          void get().fetchMantaProfiles()
        }
        return result
      } catch (err) {
        console.error('Failed to create Manta cloud profile:', err)
        toast.error(
          translate('auto.store.slices.manta.profiles.f0c9e11a6d', 'Failed to create cloud profile'),
          {
            description: readIpcErrorDetail(err) ?? String(err)
          }
        )
        return null
      }
    },

    connectCurrentMantaProfile: async () => {
      const attempt = ++nextConnectAttempt
      try {
        // Pending PKCE must not block retry; newer linked waits supersede older callbacks.
        const result = await window.api.mantaProfiles.connectCurrent()
        if (attempt < appliedConnectAttempt) {
          return result
        }
        // Why: a new failure updates the toast in place; dismissing first can swallow it mid-exit.
        // A superseded attempt's late result must not clear a newer attempt's failure.
        if (attempt === nextConnectAttempt && result.status !== 'failed') {
          toast.dismiss(SIGN_IN_FAILED_TOAST_ID)
        }
        const alreadyConnected = get().mantaProfileAuthStatus?.state === 'connected'
        set({
          mantaProfileAuthStatus: result.auth,
          ...(result.status === 'connected'
            ? {
                activeMantaProfileId: result.activeProfileId,
                mantaProfiles: result.profiles
              }
            : {})
        })
        if (result.status === 'connected') {
          appliedConnectAttempt = attempt
          if (!alreadyConnected) {
            toast.success(
              translate('auto.store.slices.manta.profiles.9fcb07a796', 'Profile connected')
            )
          }
        } else if (result.status === 'unconfigured') {
          toast.error(
            translate(
              'auto.store.slices.manta.profiles.8b8fa73174',
              'Manta Cloud sign-in is not configured'
            ),
            {
              description: result.auth.setupMessage
            }
          )
        } else if (result.status === 'timed-out' && !alreadyConnected) {
          toast.error(
            translate('auto.store.slices.manta.profiles.signInTimedOut', 'Sign-in timed out')
          )
        } else if (
          result.status === 'failed' &&
          !alreadyConnected &&
          result.auth.state !== 'connected'
        ) {
          showSignInFailedToast(
            hostCopyCodeText(result.errorCode, translate, result.errorParams) ?? result.error
          )
        }
        return result
      } catch (err) {
        console.error('Failed to connect Manta profile:', err)
        if (
          attempt >= appliedConnectAttempt &&
          get().mantaProfileAuthStatus?.state !== 'connected'
        ) {
          showSignInFailedToast(readIpcErrorDetail(err) ?? String(err))
        }
        return null
      }
    },

    refreshCurrentMantaProfileAuth: async () => {
      try {
        const result = await window.api.mantaProfiles.refreshAuth()
        set({
          mantaProfileAuthStatus: result.auth,
          ...(result.status === 'refreshed'
            ? {
                activeMantaProfileId: result.activeProfileId,
                mantaProfiles: result.profiles
              }
            : {})
        })
        if (result.status === 'reconnect-required') {
          toast.error(
            translate('auto.store.slices.manta.profiles.d6e764e7db', 'Reconnect this profile')
          )
        } else if (result.status === 'failed') {
          toast.error(
            translate(
              'auto.store.slices.manta.profiles.2f6c78a039',
              'Failed to refresh profile auth'
            ),
            { description: result.error }
          )
        }
        return result
      } catch (err) {
        console.error('Failed to refresh Manta profile auth:', err)
        toast.error(
          translate('auto.store.slices.manta.profiles.2f6c78a039', 'Failed to refresh profile auth'),
          {
            description: readIpcErrorDetail(err) ?? String(err)
          }
        )
        return null
      }
    },

    signOutCurrentMantaProfile: async (options) => {
      const expectedUserId = options?.expectedUserId
      const signOutAttempt = nextConnectAttempt + 1
      const supersedeOlderConnects = (): void => {
        nextConnectAttempt = Math.max(nextConnectAttempt, signOutAttempt)
        appliedConnectAttempt = Math.max(appliedConnectAttempt, signOutAttempt)
        toast.dismiss(SIGN_IN_FAILED_TOAST_ID)
      }
      if (!expectedUserId) {
        supersedeOlderConnects()
      }
      try {
        const result = await window.api.mantaProfiles.signOutCurrent(
          expectedUserId ? { expectedUserId } : undefined
        )
        // Another account's pending sign-in must still land when its account was left alone.
        if (expectedUserId && result.status === 'signed-out') {
          supersedeOlderConnects()
        }
        set({
          mantaProfileAuthStatus: result.auth,
          ...(result.status === 'signed-out'
            ? {
                activeMantaProfileId: result.activeProfileId,
                mantaProfiles: result.profiles
              }
            : {})
        })
        if (!options?.suppressSuccessToast && result.auth.state !== 'connected') {
          toast.success(
            translate('auto.store.slices.manta.profiles.a37b5e6d37', 'Signed out of Manta')
          )
        }
        return result
      } catch (err) {
        console.error('Failed to sign out of Manta profile:', err)
        toast.error(translate('auto.store.slices.manta.profiles.83600521e7', 'Failed to sign out'), {
          description: readIpcErrorDetail(err) ?? String(err)
        })
        return null
      }
    },

    selectMantaProfileOrg: async (orgId) => {
      try {
        const result = await window.api.mantaProfiles.selectOrg({ orgId })
        set({
          mantaProfileAuthStatus: result.auth,
          ...(result.status === 'selected'
            ? {
                activeMantaProfileId: result.activeProfileId,
                mantaProfiles: result.profiles
              }
            : {})
        })
        if (result.status === 'reconnect-required') {
          toast.error(
            translate('auto.store.slices.manta.profiles.d6e764e7db', 'Reconnect this profile')
          )
        } else if (result.status === 'failed') {
          toast.error(
            translate(
              'auto.store.slices.manta.profiles.76deec8f58',
              'Failed to switch organization'
            ),
            { description: result.error }
          )
        }
        return result
      } catch (err) {
        console.error('Failed to switch Manta profile org:', err)
        toast.error(
          translate('auto.store.slices.manta.profiles.76deec8f58', 'Failed to switch organization'),
          {
            description: readIpcErrorDetail(err) ?? String(err)
          }
        )
        return null
      }
    }
  }
}
