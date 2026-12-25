import type { MantadMigrationManifest } from '../../../../../shared/mantad-migration/mantad-migration-manifest'
import {
  MANTAD_MIGRATION_DEPENDENCY_KINDS,
  type MantadMigrationDependencyKind
} from '../../../../../shared/mantad-migration/mantad-migration-preflight'
import type { PersistedState } from '../../../../../shared/manta-profiles/persisted-state-types'
import type { TerminalScrollbackSnapshotStorage } from '../../../../pty/scrollback/terminal-scrollback-snapshots'
import {
  inspectMantadMigrationSourceSessions,
  type MantadMigrationSourceSessionInspection
} from './mantad-source-session-dependencies'
import {
  collectMantadMigrationSourceDormantState,
  mantadMigrationLeavesBehind
} from '../dormancy/mantad-source-dormant-state'
import {
  createMantadMigrationSourceScope,
  mantadMigrationOwnerMatchesScope,
  mantadMigrationPartitionScope,
  type MantadMigrationSourceScope
} from '../catalog/mantad-source-scope'
import { paneBelongsToTabs } from '../../../../../shared/workspace-session/workspace-session-pane-ownership'

export type MantadMigrationSourceDependencyCensus = {
  totalCount: number
  counts: Record<MantadMigrationDependencyKind, number>
  /** Blocker names and remedies where available. */
  names?: Partial<Record<MantadMigrationDependencyKind, string[]>>
}

export function collectMantadMigrationUntransferredDependencyCensus(
  state: PersistedState,
  manifest: MantadMigrationManifest,
  storage?: TerminalScrollbackSnapshotStorage
): MantadMigrationSourceDependencyCensus {
  const scope = createMantadMigrationSourceScope({
    source: manifest.source,
    catalog: manifest.payload,
    repos: state.repos
  })
  const sessions = inspectMantadMigrationSourceSessions(state, {
    hostId: scope.hostId,
    ownerMatches: (ownerKey, partitionHostId) =>
      mantadMigrationOwnerMatchesScope(
        ownerKey,
        mantadMigrationPartitionScope(scope, partitionHostId)
      )
  })
  const dormant = collectMantadMigrationSourceDormantState(
    state,
    manifest.source,
    manifest.payload,
    storage,
    manifest.destinationEnvironmentId
  )
  const counts: Record<MantadMigrationDependencyKind, number> = {
    ...dormant.blockedCounts,
    'terminal-lease': state.sshRemotePtyLeases.filter(
      (lease) => lease.targetId === scope.targetId && lease.state !== 'terminated'
    ).length,
    // Retained recoveries can stay behind; the terminal gate still requires exit.
    'terminal-recovery': mantadMigrationLeavesBehind(state, scope.targetId)
      ? 0
      : countTerminalRecoveryState(state, scope, sessions)
  }
  return {
    counts,
    totalCount: MANTAD_MIGRATION_DEPENDENCY_KINDS.reduce((total, kind) => total + counts[kind], 0),
    names: {
      ...(dormant.blockedSessionItems.length > 0
        ? { 'workspace-session': dormant.blockedSessionItems }
        : {}),
      ...(dormant.runningAutomationItems.length > 0
        ? { 'automation-run': dormant.runningAutomationItems }
        : {})
    }
  }
}

// The terminal gate proves recovery leases exited; hook aliases add no independent terminal ownership.
function countTerminalRecoveryState(
  state: PersistedState,
  scope: MantadMigrationSourceScope,
  sessions: MantadMigrationSourceSessionInspection
): number {
  return state.migrationUnsupportedPtyEntries.filter(
    (entry) =>
      mantadMigrationOwnerMatchesScope(entry.worktreeId, scope) ||
      (entry.tabId ? sessions.tabIds.has(entry.tabId) : false) ||
      sessions.ptyIds.has(entry.ptyId) ||
      (entry.paneKey ? paneBelongsToTabs(entry.paneKey, sessions.tabIds) : false)
  ).length
}
