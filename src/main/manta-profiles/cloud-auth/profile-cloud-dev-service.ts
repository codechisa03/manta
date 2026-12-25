import type {
  CreateCloudLinkedMantaProfileArgs,
  MantaProfileListState
} from '../../../shared/manta-profiles/manta-profiles'
import type { ActiveMantaProfileState } from '../profile-index-store'
import { createCloudLinkedMantaProfileRecord, linkMantaProfileToCloud } from './profile-cloud-index'
import { readCloudSession, signInCloudSession } from '../cloud-session/profile-cloud-session-owner'
import { createDevMantaCloudSession } from './profile-cloud-dev-auth'

type DevCreateProfileResult =
  | {
      status: 'created'
      list: Awaited<ReturnType<typeof createCloudLinkedMantaProfileRecord>>
    }
  | { status: 'reconnect-required' }

type DevMutationResult =
  | {
      status: 'updated'
      list: MantaProfileListState
    }
  | { status: 'reconnect-required' }

export function connectDevMantaCloudProfile(
  active: ActiveMantaProfileState,
  userDataPath: string
): MantaProfileListState {
  const session = createDevMantaCloudSession({ localProfileId: active.profile.id })
  signInCloudSession(active.profile.id, userDataPath, session)
  return linkMantaProfileToCloud(
    active.profile.id,
    session.cloud,
    userDataPath,
    session.capabilities
  )
}

export async function createDevCloudLinkedMantaProfile(
  active: ActiveMantaProfileState,
  userDataPath: string,
  args: CreateCloudLinkedMantaProfileArgs,
  initialize?: (profileId: string) => void | Promise<void>
): Promise<DevCreateProfileResult> {
  if (readCloudSession(active.profile.id, userDataPath).status !== 'found') {
    return { status: 'reconnect-required' }
  }
  const session = createDevMantaCloudSession({ orgId: args.orgId })
  const list = await createCloudLinkedMantaProfileRecord(
    session.cloud,
    { name: args.name, capabilities: session.capabilities },
    userDataPath,
    (profileId) => signInCloudSession(profileId, userDataPath, session),
    initialize
  )
  return { status: 'created', list }
}

export function refreshDevMantaCloudProfile(
  active: ActiveMantaProfileState,
  userDataPath: string
): DevMutationResult {
  if (
    !active.profile.cloud ||
    readCloudSession(active.profile.id, userDataPath).status !== 'found'
  ) {
    return { status: 'reconnect-required' }
  }
  const session = createDevMantaCloudSession({
    localProfileId: active.profile.id,
    cloudProfileId: active.profile.cloud.cloudProfileId,
    orgId: active.profile.cloud.activeOrgId
  })
  signInCloudSession(active.profile.id, userDataPath, session)
  return {
    status: 'updated',
    list: linkMantaProfileToCloud(
      active.profile.id,
      session.cloud,
      userDataPath,
      session.capabilities
    )
  }
}

export function selectDevMantaCloudOrg(
  active: ActiveMantaProfileState,
  userDataPath: string,
  orgId: string
): DevMutationResult {
  if (
    !active.profile.cloud ||
    readCloudSession(active.profile.id, userDataPath).status !== 'found'
  ) {
    return { status: 'reconnect-required' }
  }
  const session = createDevMantaCloudSession({
    localProfileId: active.profile.id,
    cloudProfileId: active.profile.cloud.cloudProfileId,
    orgId
  })
  signInCloudSession(active.profile.id, userDataPath, session)
  return {
    status: 'updated',
    list: linkMantaProfileToCloud(
      active.profile.id,
      session.cloud,
      userDataPath,
      session.capabilities
    )
  }
}
