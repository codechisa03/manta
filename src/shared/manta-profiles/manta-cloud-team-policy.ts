import { compareAppVersions, isValidAppVersion } from '../app-lifecycle/identity/app-version'
import type { MantaCloudCapabilities } from './manta-cloud-capabilities'
import type { MantaProfileAuthStatus } from './manta-profiles'

import type { MantaCloudTeamPolicy } from './manta-cloud-team-policy-schema'

export type { RequiredPluginRule, MantaCloudTeamPolicy } from './manta-cloud-team-policy-schema'

export const MANTA_CLOUD_TEAM_SETTINGS = 'team_settings'
export const MANTA_CLOUD_DESKTOP_REPORTING = 'desktop.deviceReporting'

export const MANTA_CLOUD_TEAM_POLICY_FLAGS = {
  mobileRelay: 'relay.use',
  bots: 'desktop.bots',
  computerUse: 'desktop.computerUse',
  agentFullAccess: 'agents.fullAccess',
  browserUse: 'desktop.browserUse',
  browserCookieImport: 'browser.cookieImport',
  browserPasswordImport: 'browser.passwordImport',
  browserAgentCookieAccess: 'browser.agentCookieAccess',
  browserExtensions: 'browser.extensions',
  cloudVoice: 'voice.cloud',
  keepAwake: 'desktop.keepAwake',
  artifactSharing: 'artifacts.share',
  skillSharing: 'skills.share',
  plugins: 'desktop.plugins',
  officialPlugins: 'plugins.official',
  communityPlugins: 'plugins.community',
  allowMemberSources: 'plugins.memberSources'
} as const

export type MantaCloudTeamFeatureFlag =
  (typeof MANTA_CLOUD_TEAM_POLICY_FLAGS)[keyof typeof MANTA_CLOUD_TEAM_POLICY_FLAGS]

export function getGoverningTeamCapabilities(
  capabilities: MantaCloudCapabilities | undefined
): MantaCloudCapabilities | undefined {
  return capabilities?.flags?.[MANTA_CLOUD_TEAM_SETTINGS] === true &&
    capabilities.teamPolicy?.orgIds?.length
    ? capabilities
    : undefined
}

export function getDesktopReportingOrgIds(
  capabilities: MantaCloudCapabilities | undefined
): string[] {
  if (capabilities?.flags[MANTA_CLOUD_DESKTOP_REPORTING] !== true) {
    return []
  }
  const policy = getGoverningTeamCapabilities(capabilities)?.teamPolicy
  return policy?.reportingOrgIds?.filter((id) => policy.orgIds.includes(id)) ?? []
}

export function isMantaCloudTeamFeatureBlocked(
  auth: MantaProfileAuthStatus | null,
  flag: MantaCloudTeamFeatureFlag
): boolean {
  return getMantaCloudTeamCapabilities(auth)?.flags[flag] === false
}

export function getMantaCloudTeamCapabilities(
  auth: MantaProfileAuthStatus | null
): MantaCloudCapabilities | undefined {
  return auth?.state === 'connected' && auth.cloud
    ? getGoverningTeamCapabilities(auth.capabilities)
    : undefined
}

/**
 * Whether the client is below the team policy's minimumVersion and must take the
 * required update even when local automatic updates are Off or disableUpdates is set.
 */
export function teamRequiresMinimumUpdateFor(
  policy: Pick<MantaCloudTeamPolicy, 'minimumVersion'> | undefined,
  currentVersion: string | null
): boolean {
  return (
    policy?.minimumVersion !== undefined &&
    currentVersion !== null &&
    isValidAppVersion(currentVersion) &&
    compareAppVersions(currentVersion, policy.minimumVersion) < 0
  )
}

/**
 * Whether the team's disableUpdates veto applies to this client. Mirrors the main
 * process's isTeamUpdatesDisabled: a client below the policy's minimumVersion must
 * still be able to check for and take the required update.
 */
export function teamDisablesUpdatesFor(
  policy: Pick<MantaCloudTeamPolicy, 'disableUpdates' | 'minimumVersion'> | undefined,
  currentVersion: string | null
): boolean {
  if (policy?.disableUpdates !== true) {
    return false
  }
  return !teamRequiresMinimumUpdateFor(policy, currentVersion)
}

export function managesUpdates(
  policy:
    | Pick<
        MantaCloudTeamPolicy,
        'updateChannel' | 'updateDelayDays' | 'minimumVersion' | 'disableUpdates' | 'forceUpdates'
      >
    | undefined
): boolean {
  return (
    policy?.updateChannel !== undefined ||
    policy?.updateDelayDays !== undefined ||
    policy?.minimumVersion !== undefined ||
    policy?.disableUpdates === true ||
    policy?.forceUpdates === true
  )
}
