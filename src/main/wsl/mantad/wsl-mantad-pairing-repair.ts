/** Use the managed SSH repair gate for refused WSL enrollment: serialize, cap attempts and require the pinned host key. Read new offers inside the local distro. */
import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  findWslHostDeployment,
  refreshWslHostPairing
} from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { readActiveManagedMantadReadiness } from '../../managed-server/lifecycle/mantad-managed-bound-port'
import {
  ManagedMantadPairingRepairs,
  type ManagedMantadPairingRepairDeps
} from '../../managed-server/lifecycle/mantad-managed-pairing-repair'

import { MantadManagedPairingRepairFailedError } from '../../managed-server/lifecycle/mantad-managed-pairing-repair-failure'
import { notifyManagedMantadPairingRepaired } from '../../managed-server/lifecycle/mantad-managed-pairing-repaired-listener'
import type { WslMantadHostTarget } from './wsl-mantad-host-target'
import { type WslMantadHostTransport, createWslMantadHostTransport } from './wsl-mantad-host-transport'
import type { WslMantadPairingRecovery } from './wsl-mantad-pairing-identity'
import {
  assertBackgroundStillRunning,
  assertNoBackgroundStopAtSpawn,
  isBackgroundFenced,
  proveBackgroundRunningNow
} from './wsl-mantad-background-stop-fences'

type WslMantadHostAccess = { target: WslMantadHostTarget; connection: WslMantadHostTransport }

export function liveWslMantadPairingRepairDeps(
  userDataPath: string
): ManagedMantadPairingRepairDeps<WslMantadHostAccess> {
  const record = async (environmentId: string) => {
    const found = await findWslHostDeployment(userDataPath, environmentId)
    if (!found) {
      throw new MantadManagedPairingRepairFailedError('this server is not a WSL host')
    }
    return found
  }
  return {
    resolve: async (environmentId) => await resolveEnvironment(userDataPath, environmentId),
    connect: async (environment: KnownRuntimeEnvironment) => {
      const target: WslMantadHostTarget = {
        kind: 'wsl',
        id: environment.id,
        distro: (await record(environment.id)).distro,
        label: environment.name
      }
      // A no-boot connect's repair runs after its deploy, under its still-held stop fence. A
      // terminate nothing has reported yet leaves no note or mark, so each wsl.exe (a loop's too)
      // first proves the distro runs: a live loop's answer, else a running list.
      const connection = createWslMantadHostTransport({ target })
      if (isBackgroundFenced(target.distro)) {
        connection.gateSpawns(
          () => assertNoBackgroundStopAtSpawn(target.distro),
          (requestedAt) => proveBackgroundRunningNow(target.distro, requestedAt)
        )
      }
      return { target, connection }
    },
    readReadiness: async (access) => {
      try {
        // A dial the terminate killed may precede this repair: a background one re-proves first.
        await assertBackgroundStillRunning(access.target.distro)
        return await readActiveManagedMantadReadiness(access)
      } finally {
        access.connection.dispose()
      }
    },
    ports: async (environment) => {
      const found = await findWslHostDeployment(userDataPath, environment.id)
      return found ? { localPort: found.localPort, remotePort: found.remotePort } : null
    },
    refresh: async (environmentId, pairingCode) => {
      const { localPort, remotePort } = await record(environmentId)
      return (
        await refreshWslHostPairing(userDataPath, environmentId, {
          pairingCode,
          localPort,
          remotePort
        })
      ).environment
    },
    repaired: notifyManagedMantadPairingRepaired,
    now: Date.now
  }
}

/** One gate per desktop, so the cap and a standing failure hold across every WSL connect. */
export function createWslMantadPairingRecovery(
  userDataPath: string,
  deps: ManagedMantadPairingRepairDeps<WslMantadHostAccess> = liveWslMantadPairingRepairDeps(
    userDataPath
  )
): Omit<WslMantadPairingRecovery, 'environmentId'> {
  return { repairs: new ManagedMantadPairingRepairs(deps), resolve: deps.resolve }
}
