/** The WSL host service supplies visible demand; these production probes serve the WSL liveness supervisor. */
import {
  probeThenWatchWslMantadBridges,
  type WslMantadBridgeActivity
} from './wsl-mantad-bridge-activity'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import {
  type MantadTerminalCensus,
  UNVERIFIABLE_MANTAD_TERMINAL_CENSUS
} from '../../../shared/remote-runtime/mantad-lifecycle/mantad-terminal-census'
import { requestMantadTerminalCensus } from '../../managed-server/lifecycle/mantad-terminal-census-client'
import { subscribeSystemPowerLifecycle } from '../../power/system-power-lifecycle'
import {
  deferUntilWslDistroRunning,
  readSettledConfirmedRunningWslDistros
} from '../discovery/wsl-background-distro-gate'
import { readWslMantadLivenessRunning } from './wsl-mantad-liveness-running-read'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import { readWslGuestIdentity } from '../execution/wsl-guest-process-identity'
import type { WslMantadConnection } from './wsl-mantad-connection-types'
import type { WslMantadConnectionManager } from './wsl-mantad-connection'
import { defaultWslMantadEnvironmentId } from './wsl-mantad-deploy'
import { requireConfirmedRunning } from './wsl-mantad-connection-errors'
import { WslMantadLivenessSupervisor } from './wsl-mantad-liveness-supervisor'
import { withStopFencedWslLivenessTransport } from './wsl-mantad-liveness-transport'
import { assertBackgroundStillRunning } from './wsl-mantad-background-stop-fences'
import { openWslMantadWatch, unverifiableWslMantadWatch } from './wsl-mantad-watch'
import { isWslHostIdleStopped } from '../host-lifecycle/wsl-host-idle-stop'

function targetFor(distro: string, environmentId = defaultWslMantadEnvironmentId(distro)) {
  return { kind: 'wsl' as const, id: environmentId, distro, label: distro }
}

/** Every session counts (activation time 0): liveness asks how many survived, not how new. */
function collectWslMantadCensus(connection: WslMantadConnection): Promise<MantadTerminalCensus> {
  const offer = parsePairingCode(connection.pairingOffer)
  return offer
    ? requestMantadTerminalCensus(pairedRuntimeConnectionFromOffer(offer), 0)
    : Promise.resolve(UNVERIFIABLE_MANTAD_TERMINAL_CENSUS)
}

export function createWslMantadLivenessSupervisor(options: {
  manager: WslMantadConnectionManager
  bridgeActivity: WslMantadBridgeActivity
  holder: WslDistroHolder
  hasUserVisibleWork: (distro: string) => boolean | Promise<boolean>
}): WslMantadLivenessSupervisor {
  return new WslMantadLivenessSupervisor({
    manager: options.manager,
    readRunning: readWslMantadLivenessRunning,
    readIdentity: (distro, mantadPid) =>
      withStopFencedWslLivenessTransport(
        targetFor(distro),
        (transport) => readWslGuestIdentity(transport, mantadPid),
        () => null
      ),
    openWatch: (connection) =>
      probeThenWatchWslMantadBridges(
        () =>
          withStopFencedWslLivenessTransport(
            targetFor(connection.distro, connection.environmentId),
            (transport) => openWslMantadWatch(transport, connection.remotePort),
            unverifiableWslMantadWatch
          ),
        options.bridgeActivity,
        connection.environmentId
      ),
    collectCensus: collectWslMantadCensus,
    hasUserVisibleWork: options.hasUserVisibleWork,
    // Registered hosts use the default id; the idle-stop close lands before the exit's settle ends.
    wasIdleStopped: (distro) => isWslHostIdleStopped(defaultWslMantadEnvironmentId(distro)),
    deferUntilRunning: deferUntilWslDistroRunning,
    requireRunning: async (distro) =>
      requireConfirmedRunning(await readSettledConfirmedRunningWslDistros(distro), distro),
    assertStillRunning: assertBackgroundStillRunning,
    // Liveness is background work: the holder may re-spawn only into a distro that runs.
    ensureHolder: (distro) =>
      options.holder.ensureHeld(distro, {
        requireRunning: async () =>
          requireConfirmedRunning(await readSettledConfirmedRunningWslDistros(distro), distro)
      }),
    subscribePower: subscribeSystemPowerLifecycle
  })
}
