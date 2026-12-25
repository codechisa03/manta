import { app } from 'electron'
import { join } from 'node:path'

let mantaProfileDirectory: string | null = null

/** Browser profile ids repeat across Manta profiles ("default"), so their extension data lives per Manta profile. */
export function configureBrowserExtensionProfileDataDirectory(profileDirectory: string): void {
  mantaProfileDirectory = profileDirectory
}

/** Root of the per-browser-profile extension stores (sync storage, grants and state, DNR). */
export function getBrowserExtensionProfileDataDirectory(): string {
  return join(mantaProfileDirectory ?? app.getPath('userData'), 'browser-extensions')
}
