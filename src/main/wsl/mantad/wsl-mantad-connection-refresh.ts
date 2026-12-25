/** A reconnect that found the same mantad on the same port keeps its bridge; only its facts change. */
import type { WslMantadConnection } from './wsl-mantad-connection-types'
import type { WslMantadLaunch } from './wsl-mantad-launch-contract'

/** The connection with the launch's facts and offer, or null when none of them changed. */
export function refreshedWslMantadConnection(
  connection: WslMantadConnection,
  launch: Extract<WslMantadLaunch, { outcome: 'ready' }>,
  pairingOffer: string
): WslMantadConnection | null {
  const deferredUpdate = launch.deferredUpdate ?? null
  const changed =
    pairingOffer !== connection.pairingOffer ||
    launch.fullVersion !== connection.fullVersion ||
    launch.pid !== connection.pid ||
    JSON.stringify(deferredUpdate) !== JSON.stringify(connection.deferredUpdate)
  if (!changed) {
    return null
  }
  const { fullVersion, pid } = launch
  return { ...connection, pairingOffer, fullVersion, pid, deferredUpdate }
}
