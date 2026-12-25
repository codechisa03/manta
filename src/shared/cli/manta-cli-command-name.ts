import { getAppEnvironment, hasAppEnvironment } from '../app-lifecycle/app-environment'

export function getMantaCliCommandNameForPlatform(platform: NodeJS.Platform): string {
  if (platform === 'linux') {
    return 'manta-ide'
  }
  if (platform === 'win32') {
    return 'manta.cmd'
  }
  return 'manta'
}

/** The GNOME-conflict `manta-ide` rename is desktop-only: SSH relays and headless Manta servers put plain `manta` on PATH. */
export function skipsLinuxMantaCliRename(isRemote: boolean | undefined): boolean {
  if (isRemote) {
    return true
  }
  // Only a headless server publishes its own launcher; Windows ones (WSL launches) keep the rename.
  const launcher = hasAppEnvironment() ? getAppEnvironment().getCliLauncherPath?.() : null
  return launcher?.endsWith('/manta') ?? false
}
