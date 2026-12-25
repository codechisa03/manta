import type { StateCreator } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type {
  MantaCloudSignInProgress,
  MantaProfileAuthStatus,
  MantaProfileSummary,
  SwitchMantaProfileResult,
  TransferMantaProfileProjectArgs,
  TransferMantaProfileProjectResult
} from '../../../../../shared/manta-profiles/manta-profiles'
import type { AppState } from '../../types'
import { deferAsyncActions } from '../../lazy-async-slice-actions'
import type { MantaProfilesAuthActions } from './manta-profiles-auth-actions'

export type MantaProfilesSlice = MantaProfilesAuthActions & {
  mantaProfiles: MantaProfileSummary[]
  activeMantaProfileId: string | null
  mantaProfileAuthStatus: MantaProfileAuthStatus | null
  mantaProfileAuthStatusError: string | null
  mantaProfileAuthStatusLoading: boolean
  mantaProfileSignInProgress: MantaCloudSignInProgress | null
  mantaProfilesMultiProfileUi: boolean
  mantaProfilesLoading: boolean
  mantaProfileSwitching: boolean
  fetchMantaProfiles: () => Promise<void>
  fetchMantaProfileAuthStatus: (
    reason?: 'initial' | 'retry' | 'refresh' | 'mount'
  ) => Promise<MantaProfileAuthStatus | null>
  createLocalMantaProfile: (name?: string) => Promise<MantaProfileSummary | null>
  switchMantaProfile: (profileId: string) => Promise<SwitchMantaProfileResult | null>
  transferMantaProfileProject: (
    args: TransferMantaProfileProjectArgs
  ) => Promise<TransferMantaProfileProjectResult | null>
}

function formatAuthStatusError(err: unknown): string {
  return (
    readIpcErrorDetail(err) ??
    translate(
      'auto.store.slices.manta.profiles.authStatusFailed',
      'Could not verify your organization sign-in status.'
    )
  )
}

// Auth actions never reject; a chunk that fails to load settles to their failure result with feedback.
function authActionLoadFailure(error: unknown): null {
  console.error('Failed to load Manta profile auth actions:', error)
  toast.error(
    translate('auto.store.slices.manta.profiles.33290e88ed', 'Failed to connect profile'),
    {
      description: readIpcErrorDetail(error) ?? String(error)
    }
  )
  return null
}

// Main pushes session and team-policy changes as forced reads, so a surface mount just after a good read reuses it.
const MOUNT_READ_FRESH_MS = 60_000

const createAuthStatusReader: StateCreator<
  AppState,
  [],
  [],
  MantaProfilesSlice['fetchMantaProfileAuthStatus']
> = (set, get) => {
  let pending: Promise<MantaProfileAuthStatus | null> | null = null
  let readAt = Number.NEGATIVE_INFINITY

  return (reason = 'refresh') => {
    const { mantaProfileAuthStatus, mantaProfileAuthStatusError } = get()
    if (reason === 'initial' && (mantaProfileAuthStatus || mantaProfileAuthStatusError)) {
      return Promise.resolve(mantaProfileAuthStatus)
    }
    if (
      reason === 'mount' &&
      mantaProfileAuthStatus &&
      !mantaProfileAuthStatusError &&
      Date.now() - readAt < MOUNT_READ_FRESH_MS
    ) {
      return Promise.resolve(mantaProfileAuthStatus)
    }
    // Gate mounts and retries share a read. An auth-change notification needs a fresh snapshot.
    if (pending && reason !== 'refresh') {
      return pending
    }
    const request = Promise.resolve()
      .then(() => window.api.mantaProfiles.authStatus())
      .then((status) => {
        if (pending === request) {
          readAt = Date.now()
          set({ mantaProfileAuthStatus: status, mantaProfileAuthStatusError: null })
        }
        return status
      })
      .catch((err: unknown) => {
        if (pending === request) {
          console.error('Failed to fetch Manta profile auth status:', err)
          set({ mantaProfileAuthStatusError: formatAuthStatusError(err) })
        }
        return null
      })
      .finally(() => {
        if (pending === request) {
          pending = null
          set({ mantaProfileAuthStatusLoading: false })
        }
      })
    pending = request
    set({ mantaProfileAuthStatusLoading: true })
    return request
  }
}

export const createMantaProfilesSlice: StateCreator<AppState, [], [], MantaProfilesSlice> = (
  set,
  get,
  api
) => ({
  mantaProfiles: [],
  activeMantaProfileId: null,
  mantaProfileAuthStatus: null,
  mantaProfileAuthStatusError: null,
  mantaProfileAuthStatusLoading: false,
  mantaProfileSignInProgress: null,
  mantaProfilesMultiProfileUi: false,
  mantaProfilesLoading: false,
  mantaProfileSwitching: false,

  fetchMantaProfiles: async () => {
    set({ mantaProfilesLoading: true })
    try {
      const [state] = await Promise.all([
        window.api.mantaProfiles.list(),
        get().fetchMantaProfileAuthStatus('initial')
      ])
      set({
        activeMantaProfileId: state.activeProfileId,
        mantaProfiles: state.profiles,
        mantaProfilesMultiProfileUi: state.multiProfileUi
      })
    } catch (err) {
      console.error('Failed to fetch Manta profiles:', err)
    } finally {
      set({ mantaProfilesLoading: false })
    }
  },

  fetchMantaProfileAuthStatus: createAuthStatusReader(set, get, api),

  createLocalMantaProfile: async (name) => {
    try {
      const state = await window.api.mantaProfiles.createLocal({ name })
      set({
        activeMantaProfileId: state.activeProfileId,
        mantaProfiles: state.profiles
      })
      void get().fetchMantaProfileAuthStatus()
      return state.profile
    } catch (err) {
      console.error('Failed to create Manta profile:', err)
      toast.error(
        translate('auto.store.slices.manta.profiles.612f7f6861', 'Failed to create profile'),
        {
          description: readIpcErrorDetail(err) ?? String(err)
        }
      )
      return null
    }
  },

  // Sign-in, sign-out and org actions run on user request, so their code loads on first call.
  ...deferAsyncActions(
    () =>
      import('./manta-profiles-auth-actions').then((m) =>
        m.createMantaProfilesAuthActions(set, get, api)
      ),
    [
      'createCloudLinkedMantaProfile',
      'connectCurrentMantaProfile',
      'refreshCurrentMantaProfileAuth',
      'signOutCurrentMantaProfile',
      'selectMantaProfileOrg'
    ],
    {
      createCloudLinkedMantaProfile: authActionLoadFailure,
      connectCurrentMantaProfile: authActionLoadFailure,
      refreshCurrentMantaProfileAuth: authActionLoadFailure,
      signOutCurrentMantaProfile: authActionLoadFailure,
      selectMantaProfileOrg: authActionLoadFailure
    }
  ),

  switchMantaProfile: async (profileId) => {
    if (!profileId || profileId === get().activeMantaProfileId) {
      return { status: 'already-active' }
    }
    set({ mantaProfileSwitching: true })
    try {
      const result = await window.api.mantaProfiles.switchProfile({ profileId })
      if (result?.status !== 'relaunching' && result?.status !== 'relaunch-failed') {
        // Only a committed switch locks the switcher; stale already-active answers must unlock it.
        set({ mantaProfileSwitching: false })
      }
      return result
    } catch (err) {
      console.error('Failed to switch Manta profile:', err)
      set({ mantaProfileSwitching: false })
      toast.error(
        translate('auto.store.slices.manta.profiles.7d4bc516ee', 'Failed to switch profile'),
        {
          description: readIpcErrorDetail(err) ?? String(err)
        }
      )
      return null
    }
  },

  transferMantaProfileProject: async (args) => {
    try {
      const result = await window.api.mantaProfiles.transferProject(args)
      if (result.status === 'duplicate-target') {
        toast.error(
          translate(
            'auto.store.slices.manta.profiles.f518e89aa5',
            'Project already exists in that profile'
          )
        )
      }
      if (result.status === 'transferred' && result.appExit) {
        set({ mantaProfileSwitching: true })
      }
      return result
    } catch (err) {
      console.error('Failed to transfer Manta profile project:', err)
      toast.error(
        translate('auto.store.slices.manta.profiles.f03ae7f27b', 'Failed to transfer project'),
        {
          description: readIpcErrorDetail(err) ?? String(err)
        }
      )
      return null
    }
  }
})
