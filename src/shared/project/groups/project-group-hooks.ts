import type {
  MantaHooks,
  RepoHookSettings,
  SetupRunPolicy
} from '../../workspace-setup/manta-yaml-hook-types'
import type { SetupConfig } from '../../workspace-setup/hooks/manta-hook-setup-config'
export type GroupHookCheckResult = {
  status?: 'ok' | 'error'
  hasHooks: boolean
  hooks: MantaHooks | null
  mayNeedUpdate: boolean
  unavailable?: 'wsl-distro-stopped' | 'wsl-distro-unverifiable'
  hookSettings?: RepoHookSettings
  setupRunPolicy: SetupRunPolicy
  setupConfig: SetupConfig | null
}
