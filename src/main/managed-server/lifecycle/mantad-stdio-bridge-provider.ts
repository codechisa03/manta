// Lost channels drop their sockets but keep the listener; tunnel reconnect logic owns recovery.
import { MantadStdioBridgeUnavailableError } from '../../mantad/diagnostics/mantad-host-unavailable'
import type { MantadHostTransport } from '../install/mantad-host-transport'
import {
  checkMantadStdioBridge,
  openMantadStdioBridgeChannel,
  resolveMantadStdioBridge,
  type MantadStdioBridge
} from './mantad-stdio-bridge'
import { listenMantadStdioBridge } from './mantad-stdio-bridge-listener'

import type { RemoteCommandChannel } from '../install/remote-install-transport'
import type { SshConnection } from '../../ssh/connection/ssh-connection'
import type {
  PortForwardStartOptions,
  SshPortForwardProvider,
  StartedPortForward
} from '../../ssh/port-forwarding/ssh-port-forward-provider'

export type MantadStdioBridgeDependencies = {
  resolveBridge: (conn: MantadHostTransport, port: number) => Promise<MantadStdioBridge>
  checkBridge: (conn: MantadHostTransport, bridge: MantadStdioBridge) => Promise<unknown>
  openChannel: (conn: MantadHostTransport, bridge: MantadStdioBridge) => Promise<RemoteCommandChannel>
}

export const MANTAD_STDIO_BRIDGE_DEPENDENCIES: MantadStdioBridgeDependencies = {
  resolveBridge: resolveMantadStdioBridge,
  checkBridge: checkMantadStdioBridge,
  openChannel: openMantadStdioBridgeChannel
}

export class MantadStdioBridgePortForwardProvider implements SshPortForwardProvider {
  constructor(
    private readonly dependencies: MantadStdioBridgeDependencies = MANTAD_STDIO_BRIDGE_DEPENDENCIES
  ) {}

  canHandle(conn: SshConnection): boolean {
    return conn.getClient() !== null || conn.usesSystemSshTransport()
  }

  start(conn: SshConnection, options: PortForwardStartOptions): Promise<StartedPortForward> {
    return startMantadStdioBridge(conn, options, this.dependencies)
  }
}

export async function startMantadStdioBridge(
  host: MantadHostTransport,
  options: PortForwardStartOptions,
  deps: MantadStdioBridgeDependencies,
  maxChannels?: number
): Promise<StartedPortForward> {
  let bridge: Promise<MantadStdioBridge> | null = null
  // Retry failed bridge resolution on the next socket.
  const resolveBridge = (): Promise<MantadStdioBridge> => {
    bridge ??= deps.resolveBridge(host, options.remotePort).catch((error: unknown) => {
      bridge = null
      throw error
    })
    return bridge
  }
  try {
    await deps.checkBridge(host, await resolveBridge())
  } catch (error) {
    if (error instanceof MantadStdioBridgeUnavailableError) {
      throw error
    }
    // Lost contact does not prove bridge absence; let new sockets resolve it again.
    console.warn('[ssh] Manta stdio bridge check was unverifiable:', error)
  }
  return listenMantadStdioBridge(
    options,
    async () => {
      const resolved = await resolveBridge()
      return { channel: await deps.openChannel(host, resolved), mode: resolved.mode }
    },
    maxChannels
  )
}
