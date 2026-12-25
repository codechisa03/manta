import './constants'
import { MANTA_BROWSER_PARTITION } from '../browser/browser-session-partition'
import type { ExecutionHostId } from '../execution-host/execution-host'
import type { HostCopyCode } from '../host-copy/host-copy'
import type { MantaCloudCapabilities } from './manta-cloud-capabilities'
import type { MantaManagedAuthGateState } from './manta-managed-policy'

export const MANTA_PROFILE_INDEX_SCHEMA_VERSION = 1
export const DEFAULT_LOCAL_MANTA_PROFILE_ID = 'local-default'
export const DEFAULT_LOCAL_MANTA_PROFILE_NAME = 'Personal'
export {
  MANTA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL,
  MANTA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL
} from './manta-profile-channels'
const LEGACY_MANTA_BROWSER_SESSION_PARTITION_PREFIX = 'persist:manta-browser-session-'

export type MantaProfileAvatar = {
  kind: 'initials'
  initials: string
  color: 'neutral'
}

export type MantaProfileKind = 'local' | 'cloud-linked'

export type MantaProfileCloudSummary = {
  cloudProfileId: string
  userId: string
  email: string
  displayName?: string
  activeOrgId?: string
  activeOrgName?: string
  linkedAt: number
  lastAgentCliLock?: {
    profileId: string
    userId: string
    cloudProfileId: string
    mode: 'not_governed' | 'member' | 'off' | 'remind' | 'auto' | 'unknown'
  }
  /** Persisted when a revoked/rejected session is cleared; cleared on sign-in or explicit sign-out. */
  unexpectedSignoutEventId?: string
}

export type MantaCloudOrgSummary = {
  orgId: string
  name: string
  role?: string
}

export type { MantaCloudCapabilities, MantaCloudCapabilityFlags } from './manta-cloud-capabilities'

export type MantaCloudSessionPersistence = 'none' | 'encrypted' | 'memory-only' | 'dev-plaintext'

export type MantaProfileAuthState = 'local' | 'unconfigured' | 'connected' | 'reconnect-required'

export type MantaProfileAuthStatus = {
  activeProfileId: string
  configured: boolean
  /** Configured Manta Cloud sign-in origin (e.g. production or staging), when cloud auth is configured. */
  signInOrigin?: string
  state: MantaProfileAuthState
  persistence: MantaCloudSessionPersistence
  cloud?: MantaProfileCloudSummary
  organizations?: MantaCloudOrgSummary[]
  capabilities?: MantaCloudCapabilities
  managedGate?: MantaManagedAuthGateState
  credentialError?: string
  setupMessage?: string
}

export type MantaProfileSummary = {
  id: string
  name: string
  avatar: MantaProfileAvatar
  kind: MantaProfileKind
  createdAt: number
  updatedAt: number
  lastOpenedAt: number
  cloud?: MantaProfileCloudSummary
}

export type MantaProfileIndex = {
  schemaVersion: number
  activeProfileId: string
  profiles: MantaProfileSummary[]
}

export type MantaProfileListState = {
  activeProfileId: string
  profiles: MantaProfileSummary[]
}

export type MantaProfileListResult = MantaProfileListState & {
  // Gate the multi-profile switcher; default builds use one-profile account menus.
  multiProfileUi: boolean
}

export type CreateLocalMantaProfileArgs = {
  name?: string
}

export type CreateLocalMantaProfileResult = MantaProfileListState & {
  profile: MantaProfileSummary
}

export type CreateCloudLinkedMantaProfileArgs = {
  orgId?: string
  name?: string
}

export type SwitchMantaProfileArgs = {
  profileId: string
}

/** A committed switch or move always quits; relaunch-failed means the user must reopen Manta. */
export type MantaProfileAppExit = 'relaunching' | 'relaunch-failed'

export type SwitchMantaProfileResult = {
  status: 'already-active' | MantaProfileAppExit
}

export type TransferMantaProfileProjectMode = 'move' | 'copy'

export type TransferMantaProfileProjectArgs = {
  sourceProfileId: string
  targetProfileId: string
  repoId: string
  mode: TransferMantaProfileProjectMode
}

export type FindMantaProfileProjectsByPathArgs = {
  path: string
  connectionId?: string | null
  executionHostId?: ExecutionHostId | null
  excludeProfileId?: string | null
}

export type MantaProfileProjectPresence = {
  profileId: string
  profileName: string
  profileKind: MantaProfileKind
  repoId: string
  repoName: string
}

export type FindMantaProfileProjectsByPathResult = {
  projects: MantaProfileProjectPresence[]
}

export type TransferMantaProfileProjectResult =
  | {
      status: 'transferred'
      mode: TransferMantaProfileProjectMode
      sourceProfileId: string
      targetProfileId: string
      sourceRepoId: string
      targetRepoId: string
      targetProjectId: string | null
      appExit?: MantaProfileAppExit
    }
  | {
      status: 'duplicate-target'
      sourceProfileId: string
      targetProfileId: string
      sourceRepoId: string
      duplicateRepoId: string
    }

/** A sign-in in flight; `link` is set only while the browser has not answered yet. */
export type MantaCloudSignInProgress = { link: string | null }

export type ConnectCurrentMantaProfileResult =
  | {
      status: 'connected'
      auth: MantaProfileAuthStatus
      activeProfileId: string
      profiles: MantaProfileSummary[]
    }
  | {
      status: 'unconfigured'
      auth: MantaProfileAuthStatus
    }
  | {
      status: 'cancelled'
      auth: MantaProfileAuthStatus
    }
  | {
      status: 'timed-out'
      auth: MantaProfileAuthStatus
    }
  | {
      status: 'failed'
      auth: MantaProfileAuthStatus
      error: string
      /** A HOST_COPY code for `error`, so a client can show it in its own language. */
      errorCode?: HostCopyCode
      errorParams?: Record<string, string>
    }

export type CreateCloudLinkedMantaProfileResult =
  | {
      status: 'created'
      auth: MantaProfileAuthStatus
      activeProfileId: string
      profiles: MantaProfileSummary[]
      profile: MantaProfileSummary
    }
  | {
      status: 'unconfigured' | 'reconnect-required'
      auth: MantaProfileAuthStatus
    }
  | {
      status: 'failed'
      auth: MantaProfileAuthStatus
      error: string
    }

export type SignOutCurrentMantaProfileArgs = {
  /** Signs out only while this account is the linked one; any other account is left alone. */
  expectedUserId: string
}

export type SignOutCurrentMantaProfileResult =
  | {
      status: 'signed-out'
      auth: MantaProfileAuthStatus
      activeProfileId: string
      profiles: MantaProfileSummary[]
    }
  | { status: 'account-changed'; auth: MantaProfileAuthStatus }

export type SelectMantaProfileOrgArgs = {
  orgId: string
}

export type SelectMantaProfileOrgResult =
  | {
      status: 'selected'
      auth: MantaProfileAuthStatus
      activeProfileId: string
      profiles: MantaProfileSummary[]
    }
  | {
      status: 'unconfigured' | 'reconnect-required'
      auth: MantaProfileAuthStatus
    }
  | {
      status: 'failed'
      auth: MantaProfileAuthStatus
      error: string
    }

export type RefreshCurrentMantaProfileAuthResult =
  | {
      status: 'refreshed'
      auth: MantaProfileAuthStatus
      activeProfileId: string
      profiles: MantaProfileSummary[]
    }
  | {
      status: 'local' | 'unconfigured' | 'reconnect-required'
      auth: MantaProfileAuthStatus
    }
  | {
      status: 'failed'
      auth: MantaProfileAuthStatus
      error: string
    }

export function createDefaultLocalMantaProfile(now: number): MantaProfileSummary {
  return {
    id: DEFAULT_LOCAL_MANTA_PROFILE_ID,
    name: DEFAULT_LOCAL_MANTA_PROFILE_NAME,
    avatar: { kind: 'initials', initials: 'P', color: 'neutral' },
    kind: 'local',
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now
  }
}

function profilePartitionHash(value: string): string {
  let hash = 2166136261
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function getMantaProfileBrowserPartitionSegment(profileId: string): string {
  const safe = profileId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) || 'profile'
  return `${safe}-${profilePartitionHash(profileId)}`
}

export function getMantaProfileBrowserDefaultPartition(profileId: string): string {
  if (profileId === DEFAULT_LOCAL_MANTA_PROFILE_ID) {
    return MANTA_BROWSER_PARTITION
  }
  return `persist:manta-profile-${getMantaProfileBrowserPartitionSegment(profileId)}-browser-default`
}

export function getMantaProfileBrowserSessionPartition(
  profileId: string,
  browserSessionProfileId: string
): string {
  if (profileId === DEFAULT_LOCAL_MANTA_PROFILE_ID) {
    return `${LEGACY_MANTA_BROWSER_SESSION_PARTITION_PREFIX}${browserSessionProfileId}`
  }
  return `persist:manta-profile-${getMantaProfileBrowserPartitionSegment(
    profileId
  )}-browser-session-${browserSessionProfileId}`
}
