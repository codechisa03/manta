// Drafts stay on this desktop; commit retargets their host records and restore checks disk baselines.
import type { MantadMigrationManifest } from '../../../../../shared/mantad-migration/mantad-migration-manifest'
import type { PersistedState } from '../../../../../shared/manta-profiles/persisted-state-types'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  foldRepeatedEditorFiles,
  unsavedDraftFiles
} from '../../../../../shared/workspace-session/repeated-editor-files'
import { EDITOR_DRAFT_FIELDS } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { omitStoredFields } from '../../../../../shared/workspace-layout/persistence/stored-record-fields'
import {
  createMantadMigrationSourceScope,
  mantadMigrationOwnerMatchesScope,
  mantadMigrationPartitionScope,
  unqualifyMantadMigrationOwnerKey
} from '../catalog/mantad-source-scope'
import { mantadMigrationSessionPartitions } from '../sessions/mantad-source-session-partitions'

/** One record per unsaved text, so a file may repeat. */
export type MantadMigrationSourceDrafts = Record<string, PersistedOpenFile[]>

/** Whether another host owns this file or any unsaved text stranded on it. */
export function isHostBoundOpenFile(file: PersistedOpenFile): boolean {
  return (
    file.externalSshTargetId !== undefined ||
    Boolean(file.runtimeEnvironmentId) ||
    file.strandedDrafts?.some(isHostBoundOpenFile) === true
  )
}

export function collectMantadMigrationSourceDrafts(
  state: PersistedState,
  manifest: Pick<MantadMigrationManifest, 'source' | 'payload'>
): MantadMigrationSourceDrafts {
  const sourceScope = createMantadMigrationSourceScope({
    source: manifest.source,
    catalog: manifest.payload,
    repos: state.repos
  })
  // Prefer the host copy on duplicate files, matching app reads.
  const partitions = mantadMigrationSessionPartitions(state, sourceScope).sort(
    ([a], [b]) => Number(b === sourceScope.hostId) - Number(a === sourceScope.hostId)
  )
  const drafts = new Map<string, PersistedOpenFile[]>()
  for (const [partitionId, session] of partitions) {
    const scope = mantadMigrationPartitionScope(sourceScope, partitionId)
    for (const [ownerKey, files] of Object.entries(session.openFilesByWorktree ?? {})) {
      if (!mantadMigrationOwnerMatchesScope(ownerKey, scope)) {
        continue
      }
      const key = unqualifyMantadMigrationOwnerKey(ownerKey)
      const texts = unsavedDraftFiles(files).filter((file) => !isHostBoundOpenFile(file))
      if (texts.length > 0) {
        const moved = texts.map((file) => ({ ...structuredClone(file), worktreeId: key }))
        drafts.set(key, [...(drafts.get(key) ?? []), ...moved])
      }
    }
  }
  return Object.fromEntries(drafts)
}

/** Existing destination records win so discarded drafts cannot revive. */
export function withRenamedMantadMigrationDrafts(
  destination: WorkspaceSessionState,
  drafts: MantadMigrationSourceDrafts,
  destinationEnvironmentId: string
): WorkspaceSessionState | null {
  const openFilesByWorktree = { ...destination.openFilesByWorktree }
  let changed = false
  for (const [key, files] of Object.entries(drafts)) {
    const held = openFilesByWorktree[key] ?? []
    const heldPaths = new Set(held.map((file) => file.filePath))
    // Retarget reads and saves to the server without transferring draft contents.
    const added = files
      .filter((file) => !heldPaths.has(file.filePath))
      .map((file) => ({ ...file, runtimeEnvironmentId: destinationEnvironmentId }))
    if (added.length > 0) {
      openFilesByWorktree[key] = [...held, ...foldRepeatedEditorFiles(added)]
      changed = true
    }
  }
  return changed ? { ...destination, openFilesByWorktree } : null
}

/** Strip unsaved contents from the session sent to the server. */
export function withoutMantadMigrationDrafts(session: WorkspaceSessionState): WorkspaceSessionState {
  if (!session.openFilesByWorktree) {
    return session
  }
  return {
    ...session,
    openFilesByWorktree: Object.fromEntries(
      Object.entries(session.openFilesByWorktree).map(([key, files]) => [
        key,
        files.map((file) => omitStoredFields(file, EDITOR_DRAFT_FIELDS))
      ])
    )
  }
}
