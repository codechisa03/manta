import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import type { MantadManagedServing } from './mantad-managed-serving'
import { verifyManagedTunnelServing } from './mantad-managed-tunnel'

/** Return unverifiable on failures rather than throwing. */
export function verifyMantadManagedServing(
  userDataPath: string,
  selector: string
): Promise<MantadManagedServing> {
  return Promise.resolve()
    .then(async () => verifyManagedTunnelServing(await resolveEnvironment(userDataPath, selector)))
    .catch((error: unknown) => ({ state: 'unverifiable', detail: String(error) }))
}
