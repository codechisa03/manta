// The Manta web console, where team and admin settings are managed. The desktop only links to it;
// main opens the page in the system browser through a single-use ticket URL from auth.
import type { MantaProfileAuthStatus } from './manta-profiles/manta-profiles'

/** The capability auth sets for accounts that can use the web console. */
export const MANTA_CLOUD_CONSOLE_CAPABILITY = 'billing'

const MANTA_CLOUD_CONSOLE_SECTIONS = ['home'] as const
export type MantaCloudConsoleSection = (typeof MANTA_CLOUD_CONSOLE_SECTIONS)[number]

export type MantaCloudConsoleOpenArgs = { section: MantaCloudConsoleSection }

export type MantaCloudConsoleOpenResult =
  /** `ticketError`: a signed-in desktop's ticket failed or pointed off the allowed origins. */
  | { status: 'opened'; signedIn: boolean; ticketError?: 'failed' | 'rejected' }
  | { status: 'unconfigured' }
  | { status: 'failed'; error: string }

export function isMantaCloudConsoleSection(value: unknown): value is MantaCloudConsoleSection {
  return MANTA_CLOUD_CONSOLE_SECTIONS.some((section) => section === value)
}

/** UI only: the console re-checks access server side. */
export function isMantaCloudConsoleAvailable(auth: MantaProfileAuthStatus | null): boolean {
  return (
    auth?.state === 'connected' && auth.capabilities?.flags[MANTA_CLOUD_CONSOLE_CAPABILITY] === true
  )
}
