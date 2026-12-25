import type { OauthLoopbackOutcome } from '../../shared/oauth-loopback-ipc'
import { translateMain } from '../i18n/main-i18n'
import { mantaCallbackOutcome } from '../manta-profiles/cloud-auth/profile-cloud-callback-page'

export const oauthLoopbackOutcomeHtml = ({ ok, heading, line }: OauthLoopbackOutcome): string =>
  mantaCallbackOutcome({
    ok,
    heading:
      heading ??
      (ok
        ? translateMain('bots.toolApp.signedIn', 'Signed in')
        : translateMain('auth.callback.couldNotSignIn', 'Couldn’t sign in')),
    line:
      line ??
      (ok
        ? translateMain(
            'auth.callback.closeTabReturnManta',
            'You can close this tab and return to Manta.'
          )
        : translateMain('auth.callback.returnAndTryAgain', 'Return to Manta and try again.'))
  })

export const oauthLoopbackHoldPendingHtml = (): string =>
  mantaCallbackOutcome({
    ok: null,
    heading: translateMain('auth.callback.finishingInManta', 'Finishing in Manta'),
    line: translateMain(
      'auth.callback.checkInManta',
      'Return to Manta to check whether sign-in completed.'
    )
  })

export const oauthLoopbackStrayMessage = (): string =>
  translateMain('auth.callback.nothingToFinish', 'Nothing to finish here. Return to Manta.')
