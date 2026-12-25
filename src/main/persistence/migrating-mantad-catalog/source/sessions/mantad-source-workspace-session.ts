import type {
  MantadMigrationCatalogPayload,
  MantadMigrationManifestSource
} from '../../../../../shared/mantad-migration/mantad-migration-manifest'
import type { PersistedState } from '../../../../../shared/manta-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { MantadMigrationTerminalScrollbackSnapshot } from '../../../../../shared/mantad-migration/mantad-migration-scrollback'
import {
  extractSessionOwnersForTransfer,
  hasTransferredSessionState
} from '../../../../manta-profiles/project-transfer/profile-session-owner-transfer'
import type { TerminalScrollbackSnapshotStorage } from '../../../../pty/scrollback/terminal-scrollback-snapshots'
import {
  createMantadMigrationExportScope,
  mantadMigrationOwnerMatchesScope,
  mantadMigrationPartitionScope,
  unqualifyMantadMigrationOwnerKey
} from '../catalog/mantad-source-scope'
import {
  collectUnsupportedSessionItems,
  projectDormantSessionFocus,
  projectMainOwnedSshMigrationFocus,
  projectSessionToDestination,
  isUnsavedDraftItem,
  transferableSleepingAgentSession,
  worktreeLabel
} from './mantad-source-workspace-session-eligibility'
import { withoutLeftBehindSessionRows } from './mantad-source-left-behind-session-rows'
import {
  collectOwnedTerminalTabIds,
  dropMantadMigrationTerminalBindings
} from './mantad-source-workspace-session-layout'
import { mergeSessionFragments } from './mantad-source-workspace-session-fragments'
import {
  desktopDrafts,
  resolveCopiesForHost,
  type SessionFragment
} from './mantad-source-session-copy-resolution'
import { withoutMantadMigrationDrafts } from '../worktrees/mantad-source-draft-rename'
import { hasClosedTerminalTabRecord } from '../../../../../shared/workspace-layout/terminal-surfaces/closed-terminal-tab-tombstones'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../../shared/workspace/identity/workspace-scope'
import { mantadMigrationSessionPartitions } from './mantad-source-session-partitions'
import { collectDuplicateMantadMigrationSessionIdentities } from './mantad-source-duplicate-session-identities'
import {
  hasDuplicateMantadMigrationScrollbackDescriptors,
  type MantadMigrationScrollbackReading,
  projectMantadMigrationSessionScrollback
} from '../scrollback/mantad-source-scrollback-state'

export type MantadMigrationSourceWorkspaceSessionInspection = {
  payload: WorkspaceSessionState | undefined
  snapshots: MantadMigrationTerminalScrollbackSnapshot[]
  /** Blocker names and remedies. */
  blockedItems: string[]
  /** Retained on this desktop after confirmed "Move anyway". */
  leftBehindItems: string[]
}

const UNREADABLE_SESSION = 'saved tabs Manta could not read'

/** Unrecognized session shapes block the move rather than failing connection. */
export function collectMantadMigrationSourceWorkspaceSession(
  state: PersistedState,
  source: MantadMigrationManifestSource,
  catalog: MantadMigrationCatalogPayload,
  storage?: TerminalScrollbackSnapshotStorage,
  leaveBehind = false,
  scrollback?: MantadMigrationScrollbackReading
): MantadMigrationSourceWorkspaceSessionInspection {
  let collected: MantadMigrationSourceWorkspaceSessionInspection
  try {
    collected = collectWorkspaceSession(state, source, catalog, storage, leaveBehind, scrollback)
  } catch (error) {
    console.warn('[migration] Unreadable workspace session blocks the move:', error)
    collected = {
      payload: undefined,
      snapshots: [],
      blockedItems: [UNREADABLE_SESSION],
      leftBehindItems: []
    }
  }
  if (!leaveBehind || collected.blockedItems.length === 0) {
    return collected
  }
  // "Move anyway" can retain sessions, but desktop drafts would lose their copy and must still block.
  const drafts = desktopDrafts(state, source, catalog)
  return drafts.length > 0 || collected.blockedItems.includes(UNREADABLE_SESSION)
    ? { ...collected, blockedItems: drafts.length > 0 ? drafts : collected.blockedItems }
    : {
        payload: undefined,
        snapshots: [],
        blockedItems: [],
        leftBehindItems: [...collected.leftBehindItems, ...collected.blockedItems]
      }
}

function collectWorkspaceSession(
  state: PersistedState,
  source: MantadMigrationManifestSource,
  catalog: MantadMigrationCatalogPayload,
  storage: TerminalScrollbackSnapshotStorage | undefined,
  leaveBehind: boolean,
  scrollback: MantadMigrationScrollbackReading | undefined
): MantadMigrationSourceWorkspaceSessionInspection {
  const sourceScope = createMantadMigrationExportScope({ source, catalog, repos: state.repos })
  const fragments: SessionFragment[] = []
  const blockedItems: string[] = []
  const leftBehindItems: string[] = []
  const partitions = mantadMigrationSessionPartitions(state, sourceScope).map(
    ([partitionId, saved]) => {
      const scope = mantadMigrationPartitionScope(sourceScope, partitionId)
      // Only host-partition rows retain a copy after the move; desktop drafts cannot stay behind.
      const session = withoutLeftBehindSessionRows(saved, scope, leaveBehind, {
        leaveDrafts: partitionId !== LOCAL_EXECUTION_HOST_ID
      })
      return {
        saved,
        session,
        scope,
        terminalTabIds: collectOwnedTerminalTabIds(session, scope)
      }
    }
  )
  const sourceTerminalTabIds = new Set(
    partitions.flatMap(({ terminalTabIds }) => [...terminalTabIds])
  )
  const hasSourceHostPartition = partitions.some(
    ({ scope }) => scope.partitionHostId === scope.hostId
  )
  for (const { saved, session, scope, terminalTabIds } of partitions) {
    const sourceHostPartition = scope.partitionHostId === scope.hostId
    const unsupported = collectUnsupportedSessionItems(
      session,
      scope,
      sourceHostPartition,
      terminalTabIds,
      sourceTerminalTabIds
    )
    if (leaveBehind) {
      // Retained rows no longer block, but unsaved desktop drafts still do.
      const kept = new Set(unsupported.filter(isUnsavedDraftItem))
      blockedItems.push(...kept)
      leftBehindItems.push(
        ...collectUnsupportedSessionItems(
          withoutLeftBehindSessionRows(saved, scope),
          scope,
          sourceHostPartition,
          terminalTabIds,
          sourceTerminalTabIds
        ).filter((item) => !kept.has(item))
      )
    } else {
      blockedItems.push(...unsupported)
    }
    const fragment = extractSessionOwnersForTransfer(session, {
      mapOwnerKey: (ownerKey) =>
        mantadMigrationOwnerMatchesScope(ownerKey, scope)
          ? unqualifyMantadMigrationOwnerKey(ownerKey)
          : null,
      mapWorktreeId: unqualifyMantadMigrationOwnerKey,
      projectSessionFocus:
        sourceHostPartition && scope.partitionHostId === LOCAL_EXECUTION_HOST_ID
          ? ({ source, transferred, terminalTabIds }) =>
              projectDormantSessionFocus(source, transferred, scope, terminalTabIds)
          : undefined,
      projectSleepingAgentSession: (record) =>
        transferableSleepingAgentSession(record, session, scope, terminalTabIds)
          ? {
              ...structuredClone(record),
              worktreeId: unqualifyMantadMigrationOwnerKey(record.worktreeId),
              connectionId: null
            }
          : null
    })
    const useLocalSshFocus = scope.partitionHostId !== LOCAL_EXECUTION_HOST_ID
    if (!sourceHostPartition || useLocalSshFocus) {
      // Global client focus lives on `local`; clear any partition copy before projecting local focus.
      fragment.activeWorktreeId = null
      delete fragment.activeWorkspaceKey
      if (sourceHostPartition) {
        projectMainOwnedSshMigrationFocus(
          state.workspaceSession,
          fragment,
          scope,
          sourceTerminalTabIds
        )
      } else if (!hasSourceHostPartition && scope.partitionHostId === LOCAL_EXECUTION_HOST_ID) {
        projectMainOwnedSshMigrationFocus(
          state.workspaceSession,
          fragment,
          mantadMigrationPartitionScope(sourceScope, sourceScope.hostId),
          sourceTerminalTabIds
        )
      }
    }
    dropMantadMigrationTerminalBindings(fragment)
    if (hasTransferredSessionState(fragment)) {
      const projected = projectMantadMigrationSessionScrollback(
        projectSessionToDestination(fragment, scope),
        storage,
        leaveBehind,
        scrollback
      )
      blockedItems.push(...projected.blockedItems)
      leftBehindItems.push(...projected.leftBehindItems)
      fragments.push({
        session: projected.session,
        snapshots: projected.snapshots,
        local: scope.partitionHostId === LOCAL_EXECUTION_HOST_ID,
        sourceHost: sourceHostPartition
      })
    }
  }
  if (blockedItems.length > 0 || fragments.length === 0) {
    return { payload: undefined, snapshots: [], blockedItems, leftBehindItems }
  }
  const closedTabIds = new Set(
    partitions.flatMap(({ session }) =>
      Object.keys(session.closedTerminalTabTombstonesByTabId ?? {}).filter((tabId) =>
        hasClosedTerminalTabRecord(session.closedTerminalTabTombstonesByTabId, tabId)
      )
    )
  )
  let merged = mergeSessionFragments(
    fragments.map((fragment) => fragment.session),
    closedTabIds
  )
  let moving = fragments
  if (!merged.session && leaveBehind) {
    // Prefer the host copy as the app does, while preserving desktop drafts.
    const conflicting = new Set(merged.conflicts.map(normalizeWorkspaceSessionKeyToWorkspaceId))
    const resolved = resolveCopiesForHost(fragments, conflicting)
    if (resolved.clashingDrafts.length > 0) {
      return {
        payload: undefined,
        snapshots: [],
        blockedItems: resolved.clashingDrafts,
        leftBehindItems
      }
    }
    leftBehindItems.push(
      ...merged.conflicts.map(
        (ownerKey) => `this desktop's other copy of the tabs in ${worktreeLabel(ownerKey)}`
      )
    )
    moving = resolved.fragments
    merged = mergeSessionFragments(
      moving.map((fragment) => fragment.session),
      closedTabIds
    )
  }
  const snapshots = moving.flatMap((fragment) => fragment.snapshots)
  if (merged.session && hasDuplicateMantadMigrationScrollbackDescriptors(snapshots)) {
    return {
      payload: undefined,
      snapshots: [],
      blockedItems: ['terminal history saved twice for one pane'],
      leftBehindItems
    }
  }
  const duplicates = merged.session
    ? collectDuplicateMantadMigrationSessionIdentities(merged.session)
    : []
  if (duplicates.length > 0) {
    return { payload: undefined, snapshots: [], blockedItems: duplicates, leftBehindItems }
  }
  // Keep draft contents desktop-side; commit retargets their records to the server.
  return merged.session
    ? {
        payload: withoutMantadMigrationDrafts(merged.session),
        snapshots,
        blockedItems: [],
        leftBehindItems
      }
    : {
        payload: undefined,
        snapshots: [],
        blockedItems: merged.conflicts.map(
          (ownerKey) => `two different saved copies of the tabs in ${worktreeLabel(ownerKey)}`
        ),
        leftBehindItems
      }
}
