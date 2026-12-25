import type { ManagedMantadPreloadApi } from '../../../../../preload/api/runtime/managed-mantad-api'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

/** Web fallback stubs cannot manage SSH hosts. */
export function getManagedMantadApi(): ManagedMantadPreloadApi | undefined {
  return isWebClientLocation() ? undefined : window.api.runtimeEnvironments.managedMantad
}
