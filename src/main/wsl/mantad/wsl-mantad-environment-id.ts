import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import type { WslMantadHostTarget } from './wsl-mantad-host-target'

const WSL_MANTAD_ENVIRONMENT_ID_PREFIX = 'wsl:'

/** Every registered WSL host's environment id. */
export function defaultWslMantadEnvironmentId(distro: string): string {
  return `${WSL_MANTAD_ENVIRONMENT_ID_PREFIX}${wslDistroHolderKey(distro)}`
}

/** Synchronous, for callers that only hold an environment id. */
export function isWslMantadEnvironmentId(environmentId: string): boolean {
  return environmentId.startsWith(WSL_MANTAD_ENVIRONMENT_ID_PREFIX)
}

/** The deploy target for a distro; an explicit environment id or label wins. */
export function wslMantadHostTarget(
  distro: string,
  options: { environmentId?: string; label?: string }
): WslMantadHostTarget {
  return {
    kind: 'wsl',
    id: options.environmentId ?? defaultWslMantadEnvironmentId(distro),
    distro,
    label: options.label ?? distro
  }
}
