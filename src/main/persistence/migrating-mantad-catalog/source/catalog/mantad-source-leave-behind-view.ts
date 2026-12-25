// Offer "Move anyway" only when a consent-free preview shows it clears the blockers.
import type { StoreRuntimeState } from '../../../loading-store/store-runtime-state'
import { collectMantadMigrationUntransferredDependencyCensus } from '../sessions/mantad-source-dependency-census'
import { collectMantadMigrationSourceDormantState } from '../dormancy/mantad-source-dormant-state'
import type { MantadMigrationDeltaView } from './mantad-source-delta-view'

export function createMantadMigrationLeaveBehindView(
  runtime: Pick<StoreRuntimeState, 'state' | 'terminalScrollbackSnapshotStorage'>,
  targetId: string
): MantadMigrationDeltaView {
  // Read-only collectors make a shallow copy sufficient.
  const state = {
    ...runtime.state,
    sshTargets: runtime.state.sshTargets.map((target) =>
      target.id === targetId
        ? { ...target, managedServerLeaveBehind: { confirmedAt: new Date(0).toISOString() } }
        : target
    )
  }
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
