import type { MantadMigrationManifest } from '../../../../../shared/mantad-migration/mantad-migration-manifest'
import type { PersistedState } from '../../../../../shared/manta-profiles/persisted-state-types'
import { subtractMantadSourceWorktreeMetadata } from '../worktrees/mantad-source-worktree-metadata'
import { subtractMantadMigrationSourceAutomationState } from '../automations/mantad-source-automation-subtraction'
import { subtractMantadMigrationSourceWorkspaceSession } from '../sessions/mantad-source-workspace-session-subtraction'
import { subtractMantadMigrationClientState } from '../clients/mantad-source-client-subtraction'

/** Mutate a delta-view copy only. */
export function subtractMantadMigrationSourceDormantState(
  state: PersistedState,
  manifest: MantadMigrationManifest
): void {
  // Include state a downgraded build added even when the manifest had none.
  subtractMantadSourceWorktreeMetadata(state, manifest)
  subtractMantadMigrationSourceAutomationState(state, manifest)
  const dormant = manifest.payload.dormantState
  if (!dormant) {
    return
  }
  dormant.worktreeLineage.forEach((entry) => delete state.worktreeLineageById[entry.sourceKey])
  dormant.workspaceLineage.forEach(
    (entry) => delete state.workspaceLineageByChildKey[entry.sourceKey]
  )
  for (const preset of dormant.sparsePresets) {
    const remaining = (state.sparsePresetsByRepo[preset.repoId] ?? []).filter(
      (entry) => entry.id !== preset.id
    )
    if (remaining.length > 0) {
      state.sparsePresetsByRepo[preset.repoId] = remaining
    } else {
      delete state.sparsePresetsByRepo[preset.repoId]
    }
  }
  for (const entry of dormant.retiredWorktreeNames) {
    delete state.retiredWorktreeNamesByRepo?.[entry.repoId]
  }
  subtractMantadMigrationSourceWorkspaceSession(state, manifest)
  subtractMantadMigrationClientState(state, manifest)
  // Retain snapshot files: the prior durable profile and rollback evidence can still reference them.
}
