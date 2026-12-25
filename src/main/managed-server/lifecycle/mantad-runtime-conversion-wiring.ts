import { encodePairingOffer } from '../../../shared/remote-runtime/pairing/pairing'
import {
  getPreferredPairingOffer,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { disconnectRegisteredSshTarget } from '../../ipc/ssh/ssh-session-teardown'
import type { MantadMigrationDestinationCatalog } from '../migration/cutover/mantad-migration-cutover-coordinator'
import {
  abortRemoteMantadMigrationCatalog,
  commitRemoteMantadMigrationCatalog,
  readRemoteMantadMigrationCatalogState,
  stageRemoteMantadMigrationCatalog
} from '../migration/catalog/mantad-migration-catalog-client'
import {
  listRemoteMantadRepositories,
  type MantadServerRepository
} from '../migration/linking/mantad-server-repositories'
import {
  stageRemoteMantadMigrationBlobChunk,
  stageRemoteMantadMigrationSnapshotChunk
} from '../migration/transfers/mantad-migration-chunk-client'
import { readRemoteMantadMigrationCapabilities } from '../migration/catalog/mantad-migration-capabilities-client'
import { abortRemoteMantadMigrationCatalogByReference } from '../migration/catalog/mantad-migration-catalog-reference-client'
import {
  enableRemoteMantadAutomation,
  type EnableServerAutomation
} from '../../persistence/migrating-mantad-catalog/retained-source/mantad-migration-moved-automations'
import { censusHostRelayTerminalsFor } from '../../ssh/legacy-relay/endpoints/ssh-host-relay-census-for-target'
import { isBridgeableLease } from '../../ssh/legacy-relay/bridge/legacy-relay-bridge-leases'
import type { MantadManagedConversionArgs } from './mantad-runtime-conversion'

import {
  listRemoteMantadFolderCatalog,
  type MantadServerFolderCatalog
} from '../migration/linking/mantad-server-folder-workspaces'

export function mantadMigrationDestinationFor(
  environment: KnownRuntimeEnvironment
): MantadMigrationDestinationCatalog {
  const pairingCode = encodePairingOffer(getPreferredPairingOffer(environment))
  const options = environment.runtimeId ? { expectedRuntimeId: environment.runtimeId } : {}
  return {
    readState: (manifest) => readRemoteMantadMigrationCatalogState(pairingCode, manifest, options),
    stage: (manifest) => stageRemoteMantadMigrationCatalog(pairingCode, manifest, options),
    commit: (manifest) => commitRemoteMantadMigrationCatalog(pairingCode, manifest, options),
    abort: (manifest) => abortRemoteMantadMigrationCatalog(pairingCode, manifest, options),
    abortByReference: (manifest) =>
      abortRemoteMantadMigrationCatalogByReference(pairingCode, manifest, options),
    stageChunk: (request) => stageRemoteMantadMigrationSnapshotChunk(pairingCode, request, options),
    readCapabilities: () => readRemoteMantadMigrationCapabilities(pairingCode, options),
    stageBlobChunk: (request) => stageRemoteMantadMigrationBlobChunk(pairingCode, request, options)
  }
}

export function mantadServerRepositoriesFor(
  environment: KnownRuntimeEnvironment
): Promise<MantadServerRepository[]> {
  const pairingCode = encodePairingOffer(getPreferredPairingOffer(environment))
  return listRemoteMantadRepositories(
    pairingCode,
    environment.runtimeId ? { expectedRuntimeId: environment.runtimeId } : {}
  )
}

export function mantadServerFolderCatalogFor(
  environment: KnownRuntimeEnvironment
): Promise<MantadServerFolderCatalog> {
  const pairingCode = encodePairingOffer(getPreferredPairingOffer(environment))
  return listRemoteMantadFolderCatalog(
    pairingCode,
    environment.runtimeId ? { expectedRuntimeId: environment.runtimeId } : {}
  )
}

export function mantadServerAutomationEnablerFor(
  environment: KnownRuntimeEnvironment
): EnableServerAutomation {
  const pairingCode = encodePairingOffer(getPreferredPairingOffer(environment))
  const options = environment.runtimeId ? { expectedRuntimeId: environment.runtimeId } : {}
  return (automation) => enableRemoteMantadAutomation(pairingCode, automation, options)
}

export function conversionCollaborators(): Pick<
  MantadManagedConversionArgs,
  | 'destinationFor'
  | 'serverRepositoriesFor'
  | 'serverFolderCatalogFor'
  | 'serverAutomationEnablerFor'
  | 'censusHost'
  | 'isBridgedPaneLease'
  | 'releaseDirectSession'
> {
  return {
    destinationFor: mantadMigrationDestinationFor,
    serverRepositoriesFor: mantadServerRepositoriesFor,
    serverFolderCatalogFor: mantadServerFolderCatalogFor,
    serverAutomationEnablerFor: mantadServerAutomationEnablerFor,
    censusHost: (target) => censusHostRelayTerminalsFor(target)(),
    isBridgedPaneLease: isBridgeableLease,
    releaseDirectSession: disconnectRegisteredSshTarget
  }
}
