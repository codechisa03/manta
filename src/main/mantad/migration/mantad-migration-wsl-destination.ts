// In-place WSL moves require the desktop-launched mantad in the source distro to own the unchanged paths.
import type { MantadMigrationManifestSource } from '../../../shared/mantad-migration/mantad-migration-manifest'
import {
  isMantadMigrationLocalWslSource,
  MANTAD_MIGRATION_SOURCE_NOT_THIS_HOST
} from '../../../shared/mantad-migration/mantad-migration-source-kind'
import { isWslHostMantadProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import { MANTAD_WSL_DISTRO_GUID_ENV } from '../../../shared/remote-runtime/serve-supervisor/mantad-server-launch-env'

export function servesLocalWslMigrationSource(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): boolean {
  return isWslHostMantadProcess(env, platform)
}

// E2E hosts stand in for a WSL host's mantad; a real one is identified by isWslHostMantadProcess.
export const MANTA_E2E_WSL_MOVE_DESTINATION_ENV = 'MANTA_E2E_WSL_MOVE_DESTINATION'

/**
 * Whether this host is a WSL move's destination: it installs moved panes' terminal history and
 * serves their stored scrollback. Every other host keeps that wire surface off.
 */
export function servesWslMovedPaneHistory(env: NodeJS.ProcessEnv = process.env): boolean {
  return isWslHostMantadProcess(env) || env[MANTA_E2E_WSL_MOVE_DESTINATION_ENV] === '1'
}

export function assertMantadMigrationSourceServedHere(
  source: MantadMigrationManifestSource,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): void {
  if (!isMantadMigrationLocalWslSource(source)) {
    return
  }
  // WSL distro names and their UNC forms are case-insensitive.
  const distro = env.WSL_DISTRO_NAME?.trim().toLowerCase()
  if (!servesLocalWslMigrationSource(env, platform) || distro !== source.distro.toLowerCase()) {
    throw new Error(MANTAD_MIGRATION_SOURCE_NOT_THIS_HOST)
  }
  // Re-registering a distro reuses its name, not its files; require its registry ID when supplied.
  const guid = env[MANTAD_WSL_DISTRO_GUID_ENV]?.trim().toLowerCase()
  if (source.distroGuid !== undefined && guid !== source.distroGuid.toLowerCase()) {
    throw new Error(MANTAD_MIGRATION_SOURCE_NOT_THIS_HOST)
  }
}
