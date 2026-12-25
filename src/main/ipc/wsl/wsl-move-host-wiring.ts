/** The move driver's connected WSL host: the distro's server, reached through its paired runtime. */
import { encodePairingOffer } from '../../../shared/remote-runtime/pairing/pairing'
import { getPreferredPairingOffer } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { findWslHostDeployment } from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { mantadMigrationDestinationFor } from '../../managed-server/lifecycle/mantad-runtime-conversion-wiring'
import { ensureWslMoveDestinationBrowserLogins } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-browser-cookie-copy'
import { loadBrowserHub } from '../../browser/hub/browser-hub-loader'
import type { WslMoveHost } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import { commitRemoteMantadMigrationCatalog } from '../../managed-server/migration/catalog/mantad-migration-catalog-client'
import { listRemoteMantadRepositories } from '../../managed-server/migration/linking/mantad-server-repositories'
import { stageRemoteMantadMigrationBlobChunk } from '../../managed-server/migration/transfers/mantad-migration-chunk-client'
import { listRemoteMantadFolderCatalog } from '../../managed-server/migration/linking/mantad-server-folder-workspaces'
import { getWslHostService } from '../../wsl/host-lifecycle/wsl-host-service-instance'
import { defaultWslMantadEnvironmentId } from '../../wsl/mantad/wsl-mantad-deploy'
import { getRuntimeEnvironmentStatus } from '../runtime-environments/status/runtime-environment-status-probe'
import {
  connectWslMoveHostService,
  wslMoveHostServerState,
  type WslMoveHostConnectMode
} from './wsl-move-host-connect'
import { wslMoveHostHolding } from './wsl-move-host-holding'

export async function connectWslMoveHost(
  userDataPath: string,
  distro: string,
  mode: WslMoveHostConnectMode
): Promise<WslMoveHost | null> {
  const service = getWslHostService()
  const environmentId = defaultWslMantadEnvironmentId(distro)
  if (!service || !(await connectWslMoveHostService(service, userDataPath, distro, mode))) {
    return null
  }
  const { activeBrowserRoutePartitionMantaProfileId, wslHostBrowserRouteStorage } =
    await loadBrowserHub()
  const { environment: saved, notCarried } = await ensureWslMoveDestinationBrowserLogins({
    resolveEnvironment: async () => await resolveEnvironment(userDataPath, environmentId),
    resaveConnection: () => service.resaveConnection(environmentId),
    mantaProfileId: activeBrowserRoutePartitionMantaProfileId,
    resolveHostStorage: wslHostBrowserRouteStorage
  })
  const status = await getRuntimeEnvironmentStatus(userDataPath, environmentId)
  if (!status.ok) {
    return null
  }
  // A connect can start a new server; the saved id is still the last one's until this answer is stored.
  const environment = { ...saved, runtimeId: status.result.runtimeId }
  const pairingCode = encodePairingOffer(getPreferredPairingOffer(environment))
  const options = { expectedRuntimeId: environment.runtimeId }
  const distroGuid =
    (await findWslHostDeployment(userDataPath, environmentId))?.distroId ?? undefined
  return {
    environmentId,
    name: environment.name,
    ...(distroGuid ? { distroGuid } : {}),
    capabilities: status.result.capabilities ?? [],
    ...wslMoveHostServerState(service, environmentId),
    ...(notCarried ? { browserLoginsNotCarried: notCarried } : {}),
    catalog: mantadMigrationDestinationFor(environment),
    commitWithBlobs: (manifest, expectedBlobs) =>
      commitRemoteMantadMigrationCatalog(pairingCode, manifest, { ...options, expectedBlobs }),
    blobs: {
      stageChunk: (request) => stageRemoteMantadMigrationBlobChunk(pairingCode, request, options)
    },
    readHolding: async () => {
      const [repositories, folders] = await Promise.all([
        listRemoteMantadRepositories(pairingCode, options),
        listRemoteMantadFolderCatalog(pairingCode, options)
      ])
      return wslMoveHostHolding(repositories, folders.folderWorkspaces)
    }
  }
}
