// Export only additions from older builds by subtracting prior migrations from a profile copy.
import type {
  MantadMigrationCatalogPayload,
  MantadMigrationDormantStatePayload,
  MantadMigrationManifest,
  MantadMigrationManifestSource
} from '../../../../../shared/mantad-migration/mantad-migration-manifest'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { StoreRuntimeState } from '../../../loading-store/store-runtime-state'
import { subtractMantadSourceCatalogState } from './mantad-source-catalog-subtraction'
import {
  collectMantadMigrationUntransferredDependencyCensus,
  type MantadMigrationSourceDependencyCensus
} from '../sessions/mantad-source-dependency-census'
import { subtractMantadMigrationSourceDormantState } from '../dormancy/mantad-source-dormant-subtraction'
import { collectMantadMigrationSourceDormantState } from '../dormancy/mantad-source-dormant-state'
import { subtractMantadMigrationScopeWorkspaceSession } from '../sessions/mantad-source-workspace-session-subtraction'

export type MantadMigrationDeltaView = {
  getRepos: () => Repo[]
  getFolderWorkspaces: () => FolderWorkspace[]
  getProjectGroups: () => ProjectGroup[]
  collectMantadMigrationSourceDormantState: (
    source: MantadMigrationManifestSource,
    catalog: MantadMigrationCatalogPayload,
    destinationEnvironmentId?: string
  ) => MantadMigrationDormantStatePayload
  inspectMantadMigrationUntransferredDependencies: (
    manifest: MantadMigrationManifest
  ) => MantadMigrationSourceDependencyCensus
}

/** moved includes today's edits to previously migrated rows. */
export function createMantadMigrationDeltaView(
  runtime: Pick<StoreRuntimeState, 'state' | 'terminalScrollbackSnapshotStorage'>,
  moved: MantadMigrationManifest
): MantadMigrationDeltaView {
  const state = structuredClone(runtime.state)
  subtractMantadSourceCatalogState(state, moved)
  subtractMantadMigrationSourceDormantState(state, moved)
  // The server owns the moved projects' tabs now, even ones the older build left unmovable.
  subtractMantadMigrationScopeWorkspaceSession(state, moved)
  const storage = runtime.terminalScrollbackSnapshotStorage
  return {
    getRepos: () => state.repos,
    getFolderWorkspaces: () => state.folderWorkspaces,
    getProjectGroups: () => state.projectGroups,
    collectMantadMigrationSourceDormantState: (source, catalog, destinationEnvironmentId) =>
      collectMantadMigrationSourceDormantState(
        state,
        source,
        catalog,
        storage,
        destinationEnvironmentId
      ).payload,
    inspectMantadMigrationUntransferredDependencies: (manifest) =>
      collectMantadMigrationUntransferredDependencyCensus(state, manifest, storage)
  }
}
