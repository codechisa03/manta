import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { botAccountSwitchBlocker } from '../bots/bot-account-switch-blocker'
import { MantaAccountService } from '../manta-profiles/manta-account-service'
import { flushUnsavedCloudSessions } from '../manta-profiles/cloud-session/profile-cloud-session-owner'
import { installMantaServerSignIn, MantaServerSignIn } from '../manta-profiles/manta-server-sign-in'
import { GoogleConnect, installGoogleConnect } from '../google/google-connect'
import type { BotController } from '../bots/bot-controller'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import type { MantadRelay } from './mantad-relay'
import type { BackendServiceCleanup } from '../backend/service-composition'
import { mantadServedProfileId } from './mantad-served-profile'
import type * as MantadConnector from './mantad-connector'
import { scheduleTeamPolicyRefresh } from '../manta-profiles/cloud-auth/team-policy-refresh'

/** The daemon's relay host and its Manta account, which signs the relay in and out. */
export async function installMantadRelayAndAccount(
  runtime: Parameters<typeof installMantadMantaAccount>[0],
  registerCleanup: (cleanup: BackendServiceCleanup) => void
): Promise<MantadRelay> {
  const { createMantadRelay } = await import('./mantad-relay')
  const relay = createMantadRelay(registerCleanup)
  installMantadMantaAccount(runtime, relay, registerCleanup)
  return relay
}

/** The daemon's connector host, loaded on first use like its relay. */
export async function installMantadConnectorHost(
  ...args: Parameters<typeof MantadConnector.installMantadConnector>
): Promise<ReturnType<typeof MantadConnector.installMantadConnector>> {
  const { installMantadConnector } = await import('./mantad-connector')
  return installMantadConnector(...args)
}

/** mantad's Manta account: signed in only through a client that relays the code, never a browser here. */
export function installMantadMantaAccount(
  runtime: {
    bots: Pick<BotController, 'list'>
    serveMantaProfile: (profileId: string) => void
    getConnectorCloud: () => Pick<
      ConnectorCloud,
      'accountChanged' | 'signOutStarted' | 'signOutFinished' | 'signedIn'
    > | null
  },
  relay: Pick<MantadRelay, 'accountChanged' | 'signOutStarted'>,
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  /** The profile mantad serves, chosen at startup. */
  profileId = mantadServedProfileId()
): void {
  if (profileId) {
    runtime.serveMantaProfile(profileId)
  }
  const account = new MantaAccountService({
    openBrowser: async () => {
      throw new Error(
        'This server has no browser. Sign it in from a paired client or `manta auth login`.'
      )
    },
    accountBoundLinks: botAccountSwitchBlocker({
      bots: () => runtime.bots,
      profileId: () => profileId
    }),
    // A sign-out or switch on this server stops its relay and connector at once, as on the desktop.
    hooks: {
      onAuthMutation: () => {
        relay.accountChanged()
        runtime.getConnectorCloud()?.accountChanged()
      },
      onSignedIn: () => runtime.getConnectorCloud()?.signedIn(),
      onBeforeSignOut: () => {
        relay.signOutStarted()
        runtime.getConnectorCloud()?.signOutStarted()
      },
      onAfterSignOut: () => runtime.getConnectorCloud()?.signOutFinished()
    }
  })
  const server = new MantaServerSignIn({ account })
  installMantaServerSignIn(server)
  server.startDailyRefresh()
  registerCleanup(scheduleTeamPolicyRefresh(account))
  // A rotation saved only in memory would be replayed after restart and end the session family.
  getAppEnvironment().onWillQuit(flushUnsavedCloudSessions)
  registerCleanup(() => installMantaServerSignIn(null))
  // No browser here: Google sign-in prints its link and takes the pasted address, or a paired desktop's.
  installGoogleConnect(new GoogleConnect())
  registerCleanup(() => installGoogleConnect(null))
}
