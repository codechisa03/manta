import type { ServeReadiness } from '../../server/serve-readiness'
import type { MantaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { buildServePairingReadiness } from '../../server/serve-pairing-readiness'
import type { MantadHealth } from '../diagnostics/mantad-health'
import type { MantadOptions } from './mantad-start-contract'

export async function buildMantadServeReadiness(input: {
  options: MantadOptions
  runtimeId: string
  rpc: Pick<MantaRuntimeRpcServer, 'getWebSocketEndpoint' | 'createPairingOffer'>
  collectHealth: () => Promise<MantadHealth>
}): Promise<ServeReadiness> {
  return {
    runtimeId: input.runtimeId,
    ...(await buildServePairingReadiness(input.options, input.rpc)),
    // WSL CLI reconciliation runs only in desktop launch, so no repair is pending here.
    managedWslCliReconciliation: 'settled',
    // Deployers inspect readiness health to reject hosts whose terminal daemon is unavailable.
    health: await input.collectHealth()
  }
}
