// This window's Manta account, signed in or out, for tests and screenshots of what waits on sign-in.
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { MantaProfileAuthStatus } from '../../../../../shared/manta-profiles/manta-profiles'
import type { NativeChatBotKickoffView } from '../../native-chat/native-chat-bot-kickoff-view'

export const MANTA_CONNECTED: MantaProfileAuthStatus = {
  activeProfileId: 'p1',
  configured: true,
  state: 'connected',
  persistence: 'encrypted'
}
export const MANTA_SIGNED_OUT: MantaProfileAuthStatus = { ...MANTA_CONNECTED, state: 'local' }

/** Sign in as the browser would finish it: `before` runs, then the window is signed in. */
export function mantaSignIn(before?: () => unknown): AppState['connectCurrentMantaProfile'] {
  return async () => {
    await before?.()
    useAppStore.setState({ mantaProfileAuthStatus: MANTA_CONNECTED })
    return { status: 'connected', auth: MANTA_CONNECTED, activeProfileId: 'p1', profiles: [] }
  }
}

/** A bot chat that takes every send. */
export function chatTakingSends(
  send: (text: string) => Promise<boolean>
): NativeChatBotKickoffView {
  return {
    live: false,
    send,
    sendBlockedReason: () => undefined,
    bot: null,
    sessionId: 'chat-1',
    firstScreen: null,
    firstKickoffId: null
  }
}
