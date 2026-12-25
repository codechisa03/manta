import { hostMallocTunablesLaunchEnv } from '../../memory/host-malloc-tunables'
import type { MantadHostTransport } from '../../managed-server/install/mantad-host-transport'

/** An older slot would leak GLIBC_TUNABLES to user shells, so only this build's own slot gets it. */
export function withOwnBuildLaunchEnv<T extends MantadHostTransport>(
  conn: T,
  ownBuildVersion: () => string | null
): T {
  const mantadLaunchEnv: MantadHostTransport['mantadLaunchEnv'] = async (launch) => [
    ...((await conn.mantadLaunchEnv?.(launch)) ?? []),
    ...(launch.fullVersion === ownBuildVersion() ? hostMallocTunablesLaunchEnv() : [])
  ]
  // Delegate rather than spread so prototype methods survive; #private fields would still need explicit forwarding.
  return Object.create(conn, { mantadLaunchEnv: { value: mantadLaunchEnv } })
}
