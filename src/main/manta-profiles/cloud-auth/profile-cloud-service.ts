import type {
  ConnectCurrentMantaProfileResult,
  CreateCloudLinkedMantaProfileArgs,
  CreateCloudLinkedMantaProfileResult,
  MantaProfileAuthStatus,
  SelectMantaProfileOrgResult,
  SignOutCurrentMantaProfileResult
} from '../../../shared/manta-profiles/manta-profiles'
import { errorMessage } from '../../../shared/errors/error-message'
import { ensureActiveMantaProfile } from '../profile-index-store'
import { getMantaCloudAuthConfig, isMantaCloudDevAuthEnabled } from './profile-cloud-auth-config'
import {
  invalidateCloudSessionChanges,
  readCloudSession,
  signInCloudSession,
  signOutCloudSession
} from '../cloud-session/profile-cloud-session-owner'
import {
  createMantaCloudProfile,
  exchangeMantaCloudAuthCode,
  revokeMantaCloudSession
} from './profile-cloud-client'
import { cloudSignInFailure } from './profile-cloud-request-error'
import { beginMantaCloudPkceFlow, type MantaCloudBrowserReturn } from './profile-cloud-pkce'
import { mantaCloudCallbackOutcomeOf } from './profile-cloud-callback-page'
import {
  createCloudLinkedMantaProfileRecord,
  unlinkMantaProfileFromCloud
} from './profile-cloud-index'
import { runWithFreshMantaCloudSession } from '../cloud-session/profile-cloud-session-refresh'
import {
  connectDevMantaCloudProfile,
  createDevCloudLinkedMantaProfile,
  selectDevMantaCloudOrg
} from './profile-cloud-dev-service'
import { leaveAccount } from '../../phone-account-access/leave-account'
import { getMantaProfileAuthStatusFromProfile } from './profile-cloud-auth-status'
import { selectCloudOrg } from '../cloud-org/profile-cloud-org-selection'
import {
  endMantaCloudSignInProgress,
  setMantaCloudSignInLink,
  startMantaCloudSignInProgress
} from './profile-cloud-sign-in-progress'
import { clearRelayRegionPreferenceCache } from '../../runtime/mobile-cloud-relay/region-selection/relay-region-preference'

import {
  commitExchangedCloudSession,
  type CloudSessionCommitGuards
} from '../cloud-session/profile-cloud-session-commit'
import * as connectAttempts from './profile-cloud-connect-attempts'
import { loadOrCreateHostInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'

function invalidateOutstandingCloudConnectAttempts(): number {
  const epoch = connectAttempts.supersedeCloudConnectAttempts()
  endMantaCloudSignInProgress()
  return epoch
}

export function getCurrentMantaProfileAuthStatus(userDataPath: string): MantaProfileAuthStatus {
  return getMantaProfileAuthStatusFromProfile(ensureActiveMantaProfile(userDataPath), userDataPath)
}

export async function connectCurrentMantaProfile(
  userDataPath: string,
  openBrowser: (url: string) => Promise<void>,
  mayCommit?: CloudSessionCommitGuards['mayCommit']
): Promise<ConnectCurrentMantaProfileResult> {
  const active = ensureActiveMantaProfile(userDataPath)
  if (isMantaCloudDevAuthEnabled()) {
    const list = connectDevMantaCloudProfile(active, userDataPath)
    return {
      status: 'connected',
      auth: getCurrentMantaProfileAuthStatus(userDataPath),
      activeProfileId: list.activeProfileId,
      profiles: list.profiles
    }
  }

  const configState = getMantaCloudAuthConfig()
  if (!configState.configured) {
    return {
      status: 'unconfigured',
      auth: getMantaProfileAuthStatusFromProfile(active, userDataPath)
    }
  }

  const attempt = connectAttempts.beginCloudConnectAttempt()
  const browserWait = new AbortController()
  startMantaCloudSignInProgress(attempt, () => browserWait.abort())
  let respondToBrowser: MantaCloudBrowserReturn['respond'] | undefined
  const finish = (result: ConnectCurrentMantaProfileResult): ConnectCurrentMantaProfileResult => {
    respondToBrowser?.(mantaCloudCallbackOutcomeOf(result))
    return result
  }
  try {
    const code = await beginMantaCloudPkceFlow(configState.config, active.profile.id, {
      openBrowser,
      signal: browserWait.signal,
      onAuthorizeUrl: (link) => setMantaCloudSignInLink(attempt, link)
    })
    respondToBrowser = code.respond
    // The browser came back, so its link is spent.
    setMantaCloudSignInLink(attempt, null)
    if (connectAttempts.isCloudConnectAttemptSuperseded(attempt)) {
      return finish({ status: 'cancelled', auth: getCurrentMantaProfileAuthStatus(userDataPath) })
    }
    const exchange = await exchangeMantaCloudAuthCode(configState.config, {
      ...code,
      localProfileId: active.profile.id,
      // Created if missing: a first sign-in may come before anything else wrote it.
      machineId: await loadOrCreateHostInstallationId(userDataPath).catch(() => null)
    })
    const outcome = await commitExchangedCloudSession({
      config: configState.config,
      profileId: active.profile.id,
      userDataPath,
      attempt,
      exchange,
      guards: { mayCommit }
    })
    if (outcome.status === 'cancelled') {
      return finish({ status: 'cancelled', auth: getCurrentMantaProfileAuthStatus(userDataPath) })
    }
    if (outcome.status === 'refused') {
      // The refusal's English, and its code when it has one.
      return finish({
        ...outcome,
        status: 'failed',
        auth: getCurrentMantaProfileAuthStatus(userDataPath)
      })
    }
    return finish({
      status: 'connected',
      auth: getCurrentMantaProfileAuthStatus(userDataPath),
      activeProfileId: outcome.list.activeProfileId,
      profiles: outcome.list.profiles
    })
  } catch (error) {
    const message = errorMessage(error)
    if (
      message === 'manta_cloud_auth_timeout' &&
      connectAttempts.isNewestCloudConnectAttempt(attempt)
    ) {
      return finish({ status: 'timed-out', auth: getCurrentMantaProfileAuthStatus(userDataPath) })
    }
    if (
      message === 'manta_cloud_auth_timeout' ||
      message === 'manta_cloud_auth_denied' ||
      message === 'manta_cloud_auth_cancelled'
    ) {
      return finish({ status: 'cancelled', auth: getCurrentMantaProfileAuthStatus(userDataPath) })
    }
    return finish({
      status: 'failed',
      auth: getCurrentMantaProfileAuthStatus(userDataPath),
      ...cloudSignInFailure(error, message)
    })
  } finally {
    endMantaCloudSignInProgress(attempt)
  }
}

export async function signOutCurrentMantaProfile(
  userDataPath: string
): Promise<SignOutCurrentMantaProfileResult> {
  // Pending browser sign-ins must not relink after explicit sign-out.
  const signOutEpoch = invalidateOutstandingCloudConnectAttempts()
  const active = ensureActiveMantaProfile(userDataPath)
  const configState = getMantaCloudAuthConfig()
  const session = readCloudSession(active.profile.id, userDataPath)
  // Fence before network I/O so in-flight refreshes cannot save after sign-out.
  invalidateCloudSessionChanges(active.profile.id, userDataPath)
  if (!isMantaCloudDevAuthEnabled() && configState.configured && session.status === 'found') {
    await leaveAccount(userDataPath, configState.config, active.profile.cloud, session.session)
    await revokeMantaCloudSession(configState.config, session.session).catch(() => undefined)
  }
  if (connectAttempts.cloudConnectLinkEpoch() > signOutEpoch) {
    const current = ensureActiveMantaProfile(userDataPath)
    return {
      status: 'signed-out',
      auth: getCurrentMantaProfileAuthStatus(userDataPath),
      activeProfileId: current.index.activeProfileId,
      profiles: current.index.profiles
    }
  }
  signOutCloudSession(active.profile.id, userDataPath)
  const list = unlinkMantaProfileFromCloud(active.profile.id, userDataPath)
  try {
    clearRelayRegionPreferenceCache(userDataPath)
  } catch {
    // A leftover latency cache must not fail the sign-out itself.
  }
  return {
    status: 'signed-out',
    auth: getCurrentMantaProfileAuthStatus(userDataPath),
    activeProfileId: list.activeProfileId,
    profiles: list.profiles
  }
}

export async function createCloudLinkedMantaProfile(
  userDataPath: string,
  args: CreateCloudLinkedMantaProfileArgs,
  initialize?: (profileId: string) => void | Promise<void>
): Promise<CreateCloudLinkedMantaProfileResult> {
  const active = ensureActiveMantaProfile(userDataPath)
  const currentAuth = () => getCurrentMantaProfileAuthStatus(userDataPath)
  try {
    if (isMantaCloudDevAuthEnabled()) {
      const result = await createDevCloudLinkedMantaProfile(active, userDataPath, args, initialize)
      if (result.status !== 'created') {
        return {
          status: 'reconnect-required',
          auth: getMantaProfileAuthStatusFromProfile(active, userDataPath)
        }
      }
      return {
        status: 'created',
        auth: currentAuth(),
        ...result.list
      }
    }

    const configState = getMantaCloudAuthConfig()
    if (!configState.configured) {
      return {
        status: 'unconfigured',
        auth: getMantaProfileAuthStatusFromProfile(active, userDataPath)
      }
    }

    const operation = await runWithFreshMantaCloudSession(
      configState.config,
      active,
      userDataPath,
      (session) => createMantaCloudProfile(configState.config, session, args)
    )
    if (operation.status !== 'ok') {
      return { status: 'reconnect-required', auth: currentAuth() }
    }
    const created = operation.value
    const list = await createCloudLinkedMantaProfileRecord(
      created.cloud,
      { name: args.name, capabilities: created.capabilities },
      userDataPath,
      (profileId) => signInCloudSession(profileId, userDataPath, created),
      initialize
    )
    return {
      status: 'created',
      auth: currentAuth(),
      ...list
    }
  } catch (error) {
    return {
      status: 'failed',
      auth: currentAuth(),
      error: errorMessage(error)
    }
  }
}

export async function selectCurrentMantaProfileOrg(
  userDataPath: string,
  orgId: string
): Promise<SelectMantaProfileOrgResult> {
  const active = ensureActiveMantaProfile(userDataPath)
  const currentAuth = () => getCurrentMantaProfileAuthStatus(userDataPath)
  if (isMantaCloudDevAuthEnabled()) {
    const result = selectDevMantaCloudOrg(active, userDataPath, orgId)
    if (result.status !== 'updated') {
      return {
        status: 'reconnect-required',
        auth: getMantaProfileAuthStatusFromProfile(active, userDataPath)
      }
    }
    return {
      status: 'selected',
      auth: currentAuth(),
      activeProfileId: result.list.activeProfileId,
      profiles: result.list.profiles
    }
  }

  const configState = getMantaCloudAuthConfig()
  if (!configState.configured) {
    return {
      status: 'unconfigured',
      auth: getMantaProfileAuthStatusFromProfile(active, userDataPath)
    }
  }
  try {
    const list = await selectCloudOrg({
      config: configState.config,
      active,
      userDataPath,
      orgId
    })
    if (!list) {
      return { status: 'reconnect-required', auth: currentAuth() }
    }
    return {
      status: 'selected',
      auth: currentAuth(),
      activeProfileId: list.activeProfileId,
      profiles: list.profiles
    }
  } catch (error) {
    return {
      status: 'failed',
      auth: currentAuth(),
      error: errorMessage(error)
    }
  }
}
