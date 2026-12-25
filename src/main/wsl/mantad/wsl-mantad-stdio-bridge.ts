/** Each accepted loopback socket owns a pinned-Node wsl.exe stdio bridge. Avoid WSL localhost forwarding, whose startup refusal window and network-mode dependence make it unreliable. */
import {
  noteWslMantadBridgeKilledUnasked,
  observeWslMantadBridgeChannel,
  type WslMantadBridgeChannelEvents
} from './wsl-mantad-bridge-activity'
import type { MantadHostTransport } from '../../managed-server/install/mantad-host-transport'
import {
  MANTAD_STDIO_BRIDGE_DEPENDENCIES,
  startMantadStdioBridge,
  type MantadStdioBridgeDependencies
} from '../../managed-server/lifecycle/mantad-stdio-bridge-provider'
import type { StartedPortForward } from '../../ssh/port-forwarding/ssh-port-forward-provider'
import { wasWslDistroLastSeenRunningSettled } from '../discovery/wsl-background-distro-gate'
import { settleQueuedWslExits } from '../execution/wsl-running-witness'
import { WSL_UNC_RUNNING_LEASE_MS } from '../filesystem/wsl-path-blocked-distro'
import { assertWslUncPathRunning } from '../filesystem/wsl-unc-access-gate'

// One wsl.exe per socket and no SSH MaxSessions to share; this only bounds a leaky client's spawns.
const WSL_MANTAD_STDIO_BRIDGE_MAX_CHANNELS = 64

export type WslMantadStdioBridgeOptions = {
  environmentId: string
  /** The distro each bridge child runs in; a dial is refused while it is stopped. */
  distro: string
  /** mantad's loopback port inside the distro. */
  remotePort: number
  /** 0 picks a free one. */
  localPort: number
  label: string
  /** Each bridged socket's lifetime, for the liveness watch that rides the desktop's sockets. */
  events?: WslMantadBridgeChannelEvents
}

export function listenWslMantadStdioBridge(
  transport: MantadHostTransport,
  options: WslMantadStdioBridgeOptions,
  dependencies: MantadStdioBridgeDependencies = MANTAD_STDIO_BRIDGE_DEPENDENCIES
): Promise<StartedPortForward> {
  const { distro, events } = options
  return startMantadStdioBridge(
    transport,
    {
      id: `wsl-mantad:${options.environmentId}`,
      connectionId: options.environmentId,
      localHost: '127.0.0.1',
      localPort: options.localPort,
      remoteHost: '127.0.0.1',
      remotePort: options.remotePort,
      label: options.label
    },
    {
      ...dependencies,
      openChannel: async (conn, bridge) => {
        // Without a live bridge, an external stop can go unnoticed and the next spawn would boot WSL.
        const bridgeProvesRunning = (): boolean =>
          events?.proving() === true &&
          wasWslDistroLastSeenRunningSettled(distro, { maxAgeMs: WSL_UNC_RUNNING_LEASE_MS })
        let trusted = bridgeProvesRunning()
        if (trusted) {
          await settleQueuedWslExits()
          trusted = bridgeProvesRunning()
        }
        if (!trusted) {
          await assertWslUncPathRunning('', distro, { fresh: true })
        }
        const channel = noteWslMantadBridgeKilledUnasked(
          await dependencies.openChannel(conn, bridge),
          distro
        )
        return events ? observeWslMantadBridgeChannel(channel, events) : channel
      }
    },
    WSL_MANTAD_STDIO_BRIDGE_MAX_CHANNELS
  )
}

type WslMantadStdioBridgeListen = (
  transport: MantadHostTransport,
  options: WslMantadStdioBridgeOptions
) => Promise<StartedPortForward>

/** A persisted local port may be taken by now; a free one beats no connection. */
export async function listenWslMantadStdioBridgeOnPreferredPort(
  transport: MantadHostTransport,
  options: WslMantadStdioBridgeOptions,
  listen: WslMantadStdioBridgeListen = listenWslMantadStdioBridge
): Promise<StartedPortForward> {
  try {
    return await listen(transport, options)
  } catch (error) {
    if (options.localPort === 0) {
      throw error
    }
    console.warn(
      `[wsl] Could not rebind local port ${options.localPort}; picking another:`,
      error instanceof Error ? error.message : error
    )
    return listen(transport, { ...options, localPort: 0 })
  }
}
