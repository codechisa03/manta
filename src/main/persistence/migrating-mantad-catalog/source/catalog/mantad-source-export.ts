// Export copies of relay-hosted SSH state without mutating source rows.
import {
  MANTAD_MIGRATION_SCROLLBACK_CHUNK_BYTES,
  type MantadMigrationTerminalScrollbackSnapshot
} from '../../../../../shared/mantad-migration/mantad-migration-scrollback'
import type {
  MantadMigrationCatalogPayload,
  MantadMigrationDormantStatePayload,
  MantadMigrationManifest,
  MantadMigrationManifestSource
} from '../../../../../shared/mantad-migration/mantad-migration-manifest'
import { assertMantadMigrationManifestDigest } from '../../../../mantad/migration/mantad-migration-manifest-digest'
import type { PersistedState } from '../../../../../shared/manta-profiles/persisted-state-types'
import type { StoreRuntimeState } from '../../../loading-store/store-runtime-state'
import {
  collectMantadMigrationUntransferredDependencyCensus,
  type MantadMigrationSourceDependencyCensus
} from '../sessions/mantad-source-dependency-census'
import {
  collectMantadMigrationSourceDormantState,
  type MantadMigrationSourceDormantInspection
} from '../dormancy/mantad-source-dormant-state'
import {
  type MantadMigrationScrollbackReading,
  readMantadMigrationSourceScrollbackChunk
} from '../scrollback/mantad-source-scrollback-state'
import {
  createMantadMigrationDeltaView,
  type MantadMigrationDeltaView
} from './mantad-source-delta-view'
import { inspectMantadSourceWorktreeMetadata } from '../worktrees/mantad-source-worktree-metadata'
import { createMantadMigrationExportScope } from './mantad-source-scope'
import { syncMantadMigrationScrollbackRetention } from '../scrollback/mantad-source-scrollback-retention'
import { createMantadMigrationLeaveBehindView } from './mantad-source-leave-behind-view'
import {
  collectMantadMigrationSourceDrafts,
  type MantadMigrationSourceDrafts
} from '../worktrees/mantad-source-draft-rename'

type MantadSourceExportRuntime = Pick<
  StoreRuntimeState,
  'state' | 'terminalScrollbackSnapshotStorage' | 'retainedScrollbackRefsByMigrationId'
>

const mantadSourceExportContext = Symbol('MantadSourceExportPersistence')

export class MantadSourceExportPersistence {
  readonly [mantadSourceExportContext]: MantadSourceExportRuntime

  constructor(runtime: MantadSourceExportRuntime) {
    this[mantadSourceExportContext] = runtime
  }

  collectMantadMigrationSourceDormantState(
    source: MantadMigrationManifestSource,
    catalog: MantadMigrationCatalogPayload,
    destinationEnvironmentId?: string
  ): MantadMigrationDormantStatePayload {
    const runtime = this[mantadSourceExportContext]
    return collectMantadMigrationSourceDormantState(
      runtime.state,
      source,
      catalog,
      runtime.terminalScrollbackSnapshotStorage,
      destinationEnvironmentId
    ).payload
  }

  /** The export plus what it could not carry, for a move that must refuse rather than drop rows. */
  inspectMantadMigrationSourceDormantState(
    source: MantadMigrationManifestSource,
    catalog: MantadMigrationCatalogPayload,
    destinationEnvironmentId?: string,
    scrollback?: MantadMigrationScrollbackReading,
    /** Reads this view of the saved state instead; it must leave the state it is given as it was.
     *  Conflicts in `unfolded` still refuse, since a view that joins rows can hide them. */
    viewOf: (state: PersistedState) => { state: PersistedState; unfolded: PersistedState } = (
      state
    ) => ({ state, unfolded: state })
  ): MantadMigrationSourceDormantInspection {
    const runtime = this[mantadSourceExportContext]
    const { state: view, unfolded } = viewOf(runtime.state)
    const inspection = collectMantadMigrationSourceDormantState(
      view,
      source,
      catalog,
      runtime.terminalScrollbackSnapshotStorage,
      destinationEnvironmentId,
      scrollback
    )
    if (view !== unfolded) {
      const saved = inspectMantadSourceWorktreeMetadata(
        unfolded,
        createMantadMigrationExportScope({ source, catalog, repos: unfolded.repos })
      )
      const { blockedCounts } = inspection
      blockedCounts['worktree-metadata'] = Math.max(
        blockedCounts['worktree-metadata'],
        saved.blockedCount
      )
    }
    return inspection
  }

  collectMantadMigrationSourceDrafts(manifest: MantadMigrationManifest): MantadMigrationSourceDrafts {
    return collectMantadMigrationSourceDrafts(this[mantadSourceExportContext].state, manifest)
  }

  createMantadMigrationDeltaView(moved: MantadMigrationManifest): MantadMigrationDeltaView {
    return createMantadMigrationDeltaView(this[mantadSourceExportContext], moved)
  }

  /** Preview "Move anyway" without recording consent. */
  createMantadMigrationLeaveBehindView(targetId: string): MantadMigrationDeltaView {
    return createMantadMigrationLeaveBehindView(this[mantadSourceExportContext], targetId)
  }

  inspectMantadMigrationUntransferredDependencies(
    manifest: MantadMigrationManifest
  ): MantadMigrationSourceDependencyCensus {
    const runtime = this[mantadSourceExportContext]
    return collectMantadMigrationUntransferredDependencyCensus(
      runtime.state,
      manifest,
      runtime.terminalScrollbackSnapshotStorage
    )
  }

  /** Retain unfinished migrations' snapshots even if their tabs close. */
  syncMantadMigrationScrollbackRetention(pending: readonly MantadMigrationManifest[]): void {
    syncMantadMigrationScrollbackRetention(this[mantadSourceExportContext], pending)
  }

  /** Verify snapshot bytes against the signed manifest so changed buffers cannot be transferred. */
  readMantadMigrationSourceSnapshotChunk(
    manifest: MantadMigrationManifest,
    ref: string,
    offset: number
  ): { bytesBase64: string; totalBytes: number; eof: boolean } {
    assertMantadMigrationManifestDigest(manifest)
    const descriptor: MantadMigrationTerminalScrollbackSnapshot | undefined =
      manifest.payload.dormantState?.terminalScrollbackSnapshots?.find((entry) => entry.ref === ref)
    if (!descriptor) {
      throw new Error('mantad_migration_source_snapshot_unknown')
    }
    const runtime = this[mantadSourceExportContext]
    return readMantadMigrationSourceScrollbackChunk({
      state: runtime.state,
      descriptor,
      retained: [...runtime.retainedScrollbackRefsByMigrationId.values()].some((refs) =>
        refs.has(ref)
      ),
      offset,
      length: MANTAD_MIGRATION_SCROLLBACK_CHUNK_BYTES,
      storage: runtime.terminalScrollbackSnapshotStorage
    })
  }
}
