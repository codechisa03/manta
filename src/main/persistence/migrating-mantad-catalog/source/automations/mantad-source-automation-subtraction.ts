import { getAutomationRunRepoId } from '../../../../../shared/automations/history/automation-run-identity'
import type { MantadMigrationManifest } from '../../../../../shared/mantad-migration/mantad-migration-manifest'
import type { PersistedState } from '../../../../../shared/manta-profiles/persisted-state-types'
import {
  createMantadMigrationSourceScope,
  mantadMigrationOwnsRepoId
} from '../catalog/mantad-source-scope'

/** Include rows a downgraded build added to moved projects. */
export function subtractMantadMigrationSourceAutomationState(
  state: PersistedState,
  manifest: MantadMigrationManifest
): void {
  const scope = createMantadMigrationSourceScope({
    source: manifest.source,
    catalog: manifest.payload,
    repos: state.repos
  })
  const automationIds = new Set([
    ...(manifest.payload.dormantState?.automations ?? []).map((entry) => entry.id),
    ...state.automations
      .filter(
        (entry) =>
          mantadMigrationOwnsRepoId(scope, getAutomationRunRepoId(entry)) &&
          (entry.executionTargetType !== 'ssh' || entry.executionTargetId === scope.targetId)
      )
      .map((entry) => entry.id)
  ])
  const runIds = new Set((manifest.payload.dormantState?.automationRuns ?? []).map((run) => run.id))
  state.automations = state.automations.filter((entry) => !automationIds.has(entry.id))
  state.automationRuns = state.automationRuns.filter(
    (run) => !runIds.has(run.id) && !automationIds.has(run.automationId)
  )
}
