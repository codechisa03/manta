import { MantaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import type { MantaRuntimeService } from '../../runtime/manta-runtime'
import type { MantadOptions } from '../serve-startup/mantad-start-contract'
import { mantadCandidateUncommitted } from '../host-lifecycle/mantad-supervisor-channel'
import { resolveMantadWebClientRoot } from '../serve-startup/mantad-command-arguments'
import {
  clearDesktopRuntimeFallbackPort,
  mantadWsPortOptions
} from '../serve-startup/mantad-ws-port-policy'

export function createMantadRuntimeRpcServer(
  runtime: MantaRuntimeService,
  userDataPath: string,
  options: MantadOptions,
  bindHost: string,
  onRemoteRuntimeClientReady?: () => void
): MantaRuntimeRpcServer {
  clearDesktopRuntimeFallbackPort(userDataPath)
  return new MantaRuntimeRpcServer({
    runtime,
    userDataPath,
    enableWebSocket: true,
    fenceUntilCommitted: mantadCandidateUncommitted(),
    // Pin operator exposure across restarts; pairing must not silently widen a loopback bind.
    pinnedBindHost: bindHost,
    onRemoteRuntimeClientReady: onRemoteRuntimeClientReady && {
      notify: onRemoteRuntimeClientReady,
      includeForwardedPairings: Boolean(options.pairingAddress)
    },
    serveNetworkSources: {
      allowPublic: options.allowPublic === true,
      refusePublic: options.refusePublic === true,
      pairingAddress: options.pairingAddress ?? null
    },
    webClientRoot: resolveMantadWebClientRoot(options.webClientRoot),
    ...mantadWsPortOptions(options.port)
  })
}
