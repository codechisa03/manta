import type { WslHostDeferredUpdate } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { MantadTunnelIdentity } from '../../managed-server/lifecycle/mantad-managed-tunnel-identity'
import type { ServeReadiness } from '../../server/serve-readiness'
import type { MantadHostTransport } from '../../managed-server/install/mantad-host-transport'
import type { StartedPortForward } from '../../ssh/port-forwarding/ssh-port-forward-provider'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import type { WslMantadConnectionStatus } from './wsl-mantad-connection-status'
import type { WslMantadDeployOptions, WslMantadLaunch } from './wsl-mantad-launch-contract'
import type { WslMantadHostTarget } from './wsl-mantad-host-target'
import type { WslMantadPairingRecovery } from './wsl-mantad-pairing-identity'
import type { WslMantadStdioBridgeOptions } from './wsl-mantad-stdio-bridge'

/** One open bridge to a distro's mantad, as the connection manager publishes it. */
export type WslMantadConnection = {
  distro: string
  environmentId: string
  /** The loopback port on this machine the pairing offer points at. */
  localPort: number
  /** mantad's port inside the distro. */
  remotePort: number
  fullVersion: string
  /** mantad's pid inside the distro, from its pid file; null when unreadable. */
  pid: number | null
  /** The Linux account mantad runs as; null when the launch couldn't read it. */
  linuxUser: string | null
  /** The distro's default account when it differs from `linuxUser`. */
  defaultLinuxUser: string | null
  /** mantad's pairing code, with its endpoint rewritten to `ws://127.0.0.1:<localPort>`. */
  pairingOffer: string
  /** An app update the incumbent `fullVersion` is waiting to take (live terminals). */
  deferredUpdate: WslHostDeferredUpdate | null
  close(): Promise<void>
}

export type WslMantadConnectionDependencies = {
  holder?: WslDistroHolder
  getPairingOffer?: (environmentId: string) => PairingOffer | null | Promise<PairingOffer | null>
  /** The bridge port the host's record saved: rebinding it keeps the pairing across app restarts. */
  recordedLocalPort?: (environmentId: string) => number | null | Promise<number | null>
  deployAndLaunch?: (distro: string, options: WslMantadDeployOptions) => Promise<WslMantadLaunch>
  createTransport?: (target: WslMantadHostTarget) => MantadHostTransport
  listen?: (
    transport: MantadHostTransport,
    options: WslMantadStdioBridgeOptions
  ) => Promise<StartedPortForward>
  verifyIdentity?: (pairingOffer: string, readiness: ServeReadiness) => Promise<MantadTunnelIdentity>
  /** Re-pairs a refused enrolled token; without it a refusal fails the connect. */
  pairingRecovery?: Omit<WslMantadPairingRecovery, 'environmentId'>
  /** A connection (re)opened, its offer changed, or its status moved; null once it closed. */
  onChange?: (
    distro: string,
    connection: WslMantadConnection | null,
    status: WslMantadConnectionStatus
  ) => void
}
