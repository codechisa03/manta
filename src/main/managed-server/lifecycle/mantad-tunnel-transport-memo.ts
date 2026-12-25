export type MantadTunnelTransport = 'tcp_forward' | 'stdio_bridge'

const transports = new Map<string, MantadTunnelTransport>()

export function rememberMantadTunnelTransport(
  targetId: string,
  transport: MantadTunnelTransport
): void {
  transports.set(targetId, transport)
}

export function knownMantadTunnelTransport(targetId: string): MantadTunnelTransport | null {
  return transports.get(targetId) ?? null
}
