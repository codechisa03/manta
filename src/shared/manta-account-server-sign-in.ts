import type { HostAccountSignInPhase } from './agent-accounts/host-account-sign-in-types'
import type { MantaCloudOrgSummary } from './manta-profiles/manta-profiles'

/** Where the host saves its sign-in; sign-in is refused unless it is sealed. */
export type MantaAccountStorage =
  | { kind: 'os-keychain' }
  /** Sealed with a key kept on the host; `warning` is shown at sign-in and in status. */
  | { kind: 'host-key'; warning: string }
  | { kind: 'refused'; reason: string }

/** The host's one Manta account as it reports it to a client. */
export type MantaAccountServerStatus = {
  state: 'signed-in' | 'signed-out' | 'reconnect-required' | 'unconfigured'
  userId?: string
  email?: string
  displayName?: string
  orgId?: string
  orgName?: string
  organizations?: MantaCloudOrgSummary[]
  /** When Manta Cloud last confirmed the session (capability refresh), epoch ms. */
  lastConfirmedAt?: number
  /** Why the host signed out on its own, when it knows. */
  reason?: string
  storage: MantaAccountStorage
}

/** `switch-account` replaces a signed-in account; `sign-in` is refused while one is signed in. */
export type MantaAccountSignInIntent = 'sign-in' | 'switch-account'

export type MantaAccountMachinePlatform = 'macos' | 'linux' | 'windows'

/** Everything the client needs to build the authorize link; the verifier stays on the host. */
export type MantaAccountAuthorizeRequest = {
  authorizeEndpoint: string
  /** The client refuses when this is not its own Manta Cloud, before spending the single-use code. */
  authorizeOrigin: string
  clientId: string
  scope: string
  codeChallenge: string
  codeChallengeMethod: 'S256'
  state: string
  nonce: string
  localProfileId: string
  machineLabel: string
  machinePlatform: MantaAccountMachinePlatform
  /** The page that shows a code to paste, for terminal and phone sign-ins. */
  hostedCodePageUrl: string
}

/** Approve in any browser: the person opens the link, checks the code matches, and approves;
 * the host learns of it from Manta Cloud, so nothing is copied back. */
export type MantaAccountApprovalPrompt = {
  kind: 'approve-in-browser'
  verificationUrl: string
  /** Shown in the terminal and on the approval page, so the person can tell the two belong together. */
  userCode: string
  machineLabel: string
  expiresAt: number
}

// Why a fixed list: a paired computer sends this link and the phone opens it, so the phone can't take
// that computer's word for which site its Manta Cloud is.
// Why a prefix and not `new URL().origin`: React Native's URL reads parts with regexes, not a real
// parser. The computer always sends the normalized link, so its text starts with the origin and `/`.
// Keep in step with PRODUCTION_API_BASE_URL in profile-cloud-auth-config.ts if the sign-in host moves.
const MANTA_CLOUD_SIGN_IN_PAGE_PREFIXES: readonly string[] = ['https://login.onmanta.dev/']

/** Whether `url` has the same http(s) origin as `expectedUrl` (an origin or endpoint URL) with no userinfo. */
export function isOnMantaCloudOrigin(url: string, expectedUrl: string): boolean {
  try {
    const actual = new URL(url)
    const expected = new URL(expectedUrl)
    return (
      (actual.protocol === 'https:' || actual.protocol === 'http:') &&
      actual.origin === expected.origin &&
      !actual.username &&
      !actual.password
    )
  } catch {
    return false
  }
}

/** Whether `url` is a page of Manta Cloud's own sign-in site (configured origin, or production by default). */
export function isMantaCloudSignInPage(url: string, configuredOrigin?: string | null): boolean {
  if (configuredOrigin) {
    return isOnMantaCloudOrigin(url, configuredOrigin)
  }
  return MANTA_CLOUD_SIGN_IN_PAGE_PREFIXES.some((prefix) => url.startsWith(prefix))
}

export type MantaAccountSignInPrompt = MantaAccountAuthorizeRequest | MantaAccountApprovalPrompt

export function isMantaAccountApprovalPrompt(
  prompt: MantaAccountSignInPrompt | undefined
): prompt is MantaAccountApprovalPrompt {
  return prompt !== undefined && 'kind' in prompt && prompt.kind === 'approve-in-browser'
}

export type MantaAccountSignInStatus = {
  flowId: string
  provider: MantaAccountSignInIntent
  revision: number
  phase: HostAccountSignInPhase
  prompt?: MantaAccountSignInPrompt
  error?: string
  /** A HOST_COPY code for `error`; a client that knows it shows its own words, else `error`. */
  errorCode?: string
  errorParams?: Record<string, string>
  account?: MantaAccountServerStatus
}
