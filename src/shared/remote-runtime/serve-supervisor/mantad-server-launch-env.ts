import { MANTAD_IDLE_TIMEOUT_ENV } from '../mantad-lifecycle/mantad-idle-exit-env'
import { MANTAD_MANAGED_ACTIVATION_ROOT_ENV } from './mantad-managed-launch-env'

/** WSL-host launch marker; SSH guests and WSLg retain their original PATH. */
export const MANTAD_WSL_HOST_ENV = 'MANTA_WSL_MANTAD_HOST'

/** Desktop-provided registry ID; guests cannot read it themselves. */
export const MANTAD_WSL_DISTRO_GUID_ENV = 'MANTA_WSL_DISTRO_GUID'

/** The AppImage file `manta serve` runs from: mantad's slot has no Electron, so its browser helper launches this. */
export const MANTA_SERVE_APPIMAGE_ENV = 'MANTA_SERVE_APPIMAGE'

/**
 * What a client puts in a server's launch env. A user's own `mantad` started from one of the
 * server's shells is not that server, so every pane scrubs these.
 */
export const MANTAD_SERVER_LAUNCH_ENV_KEYS = [
  // Not client-managed.
  MANTAD_MANAGED_ACTIVATION_ROOT_ENV,
  // Keeps the default idle window.
  MANTAD_IDLE_TIMEOUT_ENV,
  // Not a WSL host: no migration capabilities, no /mnt/c refusal, no account-push wait.
  MANTAD_WSL_HOST_ENV,
  MANTAD_WSL_DISTRO_GUID_ENV,
  // A user's own mantad must look up its own installed app.
  MANTA_SERVE_APPIMAGE_ENV
] as const
