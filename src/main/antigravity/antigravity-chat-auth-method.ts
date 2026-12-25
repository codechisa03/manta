import { AntigravityChatAuthConfigSchema } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { antigravityChatSignIn } from './antigravity-chat-account'
import { assertAntigravityChatAuthPublished } from './antigravity-chat-auth-publication'
import { createListenerSet } from '../../shared/collections/listener-set'

/** Whether new chats run on agy's own home and login: only the Google account method. Every other
 *  choice, a malformed one, or one still being saved runs on Manta's home, whose settings.json
 *  names the method agy then uses. */
export function savedChatAuthMethod(value: unknown): string | null {
  try {
    assertAntigravityChatAuthPublished(value)
  } catch {
    return null
  }
  const parsed = AntigravityChatAuthConfigSchema.safeParse(
    value === undefined ? { method: 'oauth-personal' } : value
  )
  return parsed.success ? parsed.data.method : null
}

export const savedChatAuthIsPersonal = (value: unknown): boolean =>
  savedChatAuthMethod(value) === 'oauth-personal'

export const savedChatAuthUsesGeminiApiKey = (value: unknown): boolean =>
  savedChatAuthMethod(value) === 'gemini-api-key'

/** Google sign-in, personal or Enterprise: chats use agy's own login, wherever they run. */
export function savedChatAuthUsesAgyLogin(value: unknown): boolean {
  const method = savedChatAuthMethod(value)
  return method === 'oauth-personal' || method === 'oauth-business'
}

/** Non-Google methods agy can apply in-memory via ACP `authenticate` on an existing `~/.gemini` chat. */
export function savedChatAuthOverridesAgyHost(
  value: unknown
): value is
  | { method: 'gemini-api-key' }
  | { method: 'agent-platform'; gcpProject?: string; gcpLocation?: string } {
  const method = savedChatAuthMethod(value)
  return method === 'gemini-api-key' || method === 'agent-platform'
}

let lastRunsInMantaHome = false
let agyMantaHomeRevision = 0
const agyMantaHomeListeners = createListenerSet()

export const lastAntigravityChatRunsInMantaHome = (): boolean => lastRunsInMantaHome

/** Where new chats run on this host for the saved method: agy's own home (true) or Manta's. */
export function antigravityChatRunsOnAgyHome(savedAuth: unknown): boolean {
  const personal = savedChatAuthIsPersonal(savedAuth)
  lastRunsInMantaHome = !personal
  return personal
}

export const antigravityAgyMantaHomeRevision = (): number => agyMantaHomeRevision

export const onAntigravityAgyMantaHomeChanged = agyMantaHomeListeners.subscribe

export function onAntigravityChatApiKeyChanged(): void {
  agyMantaHomeRevision += 1
  agyMantaHomeListeners.notify()
}

const chatAuthChangeListeners = createListenerSet()

export const onAntigravityChatAuthChanged = chatAuthChangeListeners.subscribe

export function emitAntigravityChatAuthChanged(): void {
  chatAuthChangeListeners.notify()
}

export function publishAntigravitySignInAuth(auth: 'signedIn' | 'signedOut' | 'unknown'): void {
  const shown = antigravityChatSignIn.get().value
  if (shown.auth !== auth) {
    antigravityChatSignIn.set({ ...shown, auth })
  }
}
