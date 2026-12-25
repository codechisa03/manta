import { ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type {
  CreateLocalMantaProfileArgs,
  CreateLocalMantaProfileResult,
  CreateCloudLinkedMantaProfileArgs,
  CreateCloudLinkedMantaProfileResult,
  FindMantaProfileProjectsByPathArgs,
  FindMantaProfileProjectsByPathResult,
  MantaProfileAppExit,
  RefreshCurrentMantaProfileAuthResult,
  SwitchMantaProfileArgs,
  SwitchMantaProfileResult,
  TransferMantaProfileProjectArgs,
  TransferMantaProfileProjectResult,
  ConnectCurrentMantaProfileResult,
  SelectMantaProfileOrgArgs,
  SelectMantaProfileOrgResult,
  SignOutCurrentMantaProfileArgs,
  SignOutCurrentMantaProfileResult
} from '../../../shared/manta-profiles/manta-profiles'
import {
  createLocalMantaProfile,
  getMantaProfileListState,
  setActiveMantaProfile
} from '../../manta-profiles/profile-index-store'
import { initializeNewMantaProfileState } from '../../manta-profiles/storage/new-profile-state'
import { getProfileUserDataPath } from '../../manta-profiles/profile-storage-paths'
import { transferMantaProfileProject } from '../../manta-profiles/project-transfer/profile-project-transfer'
import { transferActiveProfileProject } from '../../manta-profiles/project-transfer/profile-active-transfer'
import { findMantaProfileProjectsByPath } from '../../manta-profiles/catalog/profile-project-presence'
import {
  flushActiveProfileBeforeFileMutation,
  flushActiveProfileBeforeRelaunch
} from '../../manta-profiles/storage/profile-persistence-deadline'
import { normalizeExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { MantaAccountService } from '../../manta-profiles/manta-account-service'
import {
  isMantaCloudConsoleSection,
  type MantaCloudConsoleOpenResult
} from '../../../shared/manta-cloud-console'
import { cancelMantaCloudSignIn } from '../../manta-profiles/cloud-auth/profile-cloud-sign-in-progress'
import { isSignInRequiredByManagedPolicy } from '../../manta-profiles/managed-policy/managed-policy-state'
import { profileIdFromArgs } from './manta-profile-id-arg'
import { scheduleProfileRelaunch } from './manta-profile-relaunch'
import { transferProjectArgsFromUnknown } from './manta-profile-project-transfer-args'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

export type RegisterMantaProfileHandlersOptions = {
  onBeforeRelaunch?: () => void | Promise<void>
  onRelaunchCommitted?: () => void
}

function findProjectsByPathArgsFromUnknown(args: unknown): FindMantaProfileProjectsByPathArgs {
  if (!args || typeof args !== 'object') {
    throw new Error('invalid_manta_profile_project_path')
  }
  const candidate = args as FindMantaProfileProjectsByPathArgs
  const path = typeof candidate.path === 'string' ? candidate.path.trim() : ''
  if (!path) {
    throw new Error('invalid_manta_profile_project_path')
  }
  let executionHostId: FindMantaProfileProjectsByPathArgs['executionHostId'] = null
  if (candidate.executionHostId !== null && candidate.executionHostId !== undefined) {
    if (typeof candidate.executionHostId !== 'string') {
      throw new Error('invalid_manta_profile_project_path')
    }
    executionHostId = normalizeExecutionHostId(candidate.executionHostId)
    if (!executionHostId) {
      throw new Error('invalid_manta_profile_project_path')
    }
  }
  return {
    path,
    connectionId:
      typeof candidate.connectionId === 'string' ? candidate.connectionId.trim() || null : null,
    executionHostId,
    excludeProfileId:
      typeof candidate.excludeProfileId === 'string'
        ? candidate.excludeProfileId.trim() || null
        : null
  }
}

function orgIdFromUnknown(args: unknown): string {
  if (!args || typeof args !== 'object') {
    throw new Error('invalid_manta_profile_org_selection')
  }
  const orgId = (args as SelectMantaProfileOrgArgs).orgId?.trim()
  if (!orgId) {
    throw new Error('invalid_manta_profile_org_selection')
  }
  return orgId
}

function signOutArgsFromUnknown(args: unknown): SignOutCurrentMantaProfileArgs | undefined {
  if (args === undefined) {
    return undefined
  }
  // A malformed account must not widen into signing out whoever is linked.
  if (
    typeof args !== 'object' ||
    args === null ||
    !('expectedUserId' in args) ||
    typeof args.expectedUserId !== 'string' ||
    !args.expectedUserId
  ) {
    throw new Error('invalid_manta_profile_sign_out')
  }
  return { expectedUserId: args.expectedUserId }
}

function createCloudLinkedProfileArgsFromUnknown(args: unknown): CreateCloudLinkedMantaProfileArgs {
  if (!args || typeof args !== 'object') {
    return {}
  }
  const candidate = args as CreateCloudLinkedMantaProfileArgs
  const orgId = typeof candidate.orgId === 'string' ? candidate.orgId.trim() : undefined
  const name = typeof candidate.name === 'string' ? candidate.name.trim() : undefined
  return {
    ...(orgId ? { orgId } : {}),
    ...(name ? { name } : {})
  }
}

async function runBeforeProfileRelaunch(
  options: RegisterMantaProfileHandlersOptions
): Promise<void> {
  try {
    // The active profile or its writer already changed before this hook.
    options.onRelaunchCommitted?.()
    await options.onBeforeRelaunch?.()
  } catch (error) {
    console.warn(
      '[manta-profiles] Pre-relaunch cleanup failed; continuing profile switch:',
      error instanceof Error ? error.name : typeof error
    )
  }
}

export function registerMantaProfileActionHandlers(
  store: Store,
  mantaAccount: MantaAccountService,
  options: RegisterMantaProfileHandlersOptions = {},
  ipc: IpcHandleRegistrar = ipcMain
): void {
  function initializeProfile(id: string): Promise<void> {
    const settings = store.getSettings()
    return initializeNewMantaProfileState(id, settings.telemetry, getProfileUserDataPath(), settings)
  }

  ipc.handle(
    'mantaProfiles:createLocal',
    async (_event, args?: CreateLocalMantaProfileArgs): Promise<CreateLocalMantaProfileResult> => {
      if (isSignInRequiredByManagedPolicy()) {
        throw new Error('local_profile_disabled_by_managed_policy')
      }
      return createLocalMantaProfile(args, getProfileUserDataPath(), initializeProfile)
    }
  )

  ipc.handle(
    'mantaProfiles:switch',
    async (event, args: SwitchMantaProfileArgs): Promise<SwitchMantaProfileResult> => {
      const profileId = profileIdFromArgs(args)
      const current = getMantaProfileListState()
      if (profileId === current.activeProfileId) {
        return { status: 'already-active' }
      }
      if (isSignInRequiredByManagedPolicy()) {
        const target = current.profiles.find((profile) => profile.id === profileId)
        if (!target || target.kind === 'local' || !target.cloud) {
          throw new Error('local_profile_disabled_by_managed_policy')
        }
      }

      // Flush the source profile before switching the startup index; keep its writer alive through relaunch cleanup.
      await flushActiveProfileBeforeRelaunch(store)
      setActiveMantaProfile(profileId)
      await runBeforeProfileRelaunch(options)

      return {
        status: scheduleProfileRelaunch('profile-switch', event.sender, 'profile-switched')
      }
    }
  )

  ipc.handle(
    'mantaProfiles:transferProject',
    async (
      event,
      rawArgs: TransferMantaProfileProjectArgs
    ): Promise<TransferMantaProfileProjectResult> => {
      const args = transferProjectArgsFromUnknown(rawArgs)
      const current = getMantaProfileListState()
      if (args.targetProfileId === current.activeProfileId) {
        throw new Error('active_target_manta_profile_transfer_requires_relaunch')
      }
      if (args.mode === 'move' && args.sourceProfileId === current.activeProfileId) {
        // Finish transfer before relaunch side effects so validation failure cannot strand the app quitting.
        const result = await transferActiveProfileProject(
          args,
          getProfileUserDataPath(),
          store,
          async () => {
            await runBeforeProfileRelaunch(options)
            scheduleProfileRelaunch('profile-transfer', event.sender)
          }
        )
        if (result.status === 'transferred') {
          await runBeforeProfileRelaunch(options)
          let appExit: MantaProfileAppExit
          try {
            setActiveMantaProfile(args.targetProfileId)
          } finally {
            // The source has already changed and its writer cannot resume.
            appExit = scheduleProfileRelaunch('profile-transfer', event.sender, 'project-moved')
          }
          return { ...result, appExit }
        }
        return result
      }
      if (args.sourceProfileId !== current.activeProfileId) {
        await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
        return transferMantaProfileProject(args, getProfileUserDataPath())
      }
      const maintenance = await flushActiveProfileBeforeFileMutation(store)
      try {
        return transferMantaProfileProject(args, getProfileUserDataPath())
      } finally {
        await maintenance.resume()
      }
    }
  )

  ipc.handle(
    'mantaProfiles:findProjectProfiles',
    (_event, rawArgs: FindMantaProfileProjectsByPathArgs): FindMantaProfileProjectsByPathResult =>
      findMantaProfileProjectsByPath(
        findProjectsByPathArgsFromUnknown(rawArgs),
        getProfileUserDataPath()
      )
  )

  ipc.handle('mantaProfiles:connectCurrent', (): Promise<ConnectCurrentMantaProfileResult> =>
    mantaAccount.connect()
  )

  ipc.handle('mantaProfiles:cancelSignIn', (): void => cancelMantaCloudSignIn())

  ipc.handle(
    'mantaProfiles:createCloudLinked',
    async (
      _event,
      rawArgs?: CreateCloudLinkedMantaProfileArgs
    ): Promise<CreateCloudLinkedMantaProfileResult> =>
      mantaAccount.createCloudLinked(
        createCloudLinkedProfileArgsFromUnknown(rawArgs),
        initializeProfile
      )
  )

  ipc.handle('mantaProfiles:refreshAuth', (): Promise<RefreshCurrentMantaProfileAuthResult> =>
    mantaAccount.refreshAuth()
  )

  ipc.handle(
    'mantaProfiles:signOutCurrent',
    async (_event, rawArgs?: unknown): Promise<SignOutCurrentMantaProfileResult> =>
      mantaAccount.signOut(signOutArgsFromUnknown(rawArgs))
  )

  ipc.handle(
    'mantaProfiles:selectOrg',
    async (_event, rawArgs: SelectMantaProfileOrgArgs): Promise<SelectMantaProfileOrgResult> =>
      mantaAccount.selectOrg(orgIdFromUnknown(rawArgs))
  )

  ipc.handle(
    'mantaProfiles:openCloudConsole',
    async (_event, rawArgs: unknown): Promise<MantaCloudConsoleOpenResult> => {
      const section =
        typeof rawArgs === 'object' && rawArgs !== null && 'section' in rawArgs
          ? rawArgs.section
          : undefined
      if (!isMantaCloudConsoleSection(section)) {
        return { status: 'failed', error: 'invalid_manta_cloud_console_section' }
      }
      return mantaAccount.openConsole(section)
    }
  )
}
