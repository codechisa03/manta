import type {
  MantadMigrationCatalogAbortResult,
  MantadMigrationCatalogReference,
  MantadMigrationCatalogReferenceAbortResult,
  MantadMigrationCatalogState,
  MantadMigrationManifest
} from '../../../../shared/mantad-migration/mantad-migration-manifest'
import type {
  MantadMigrationSnapshotChunkRequest,
  MantadMigrationSnapshotChunkResult
} from '../../../../shared/mantad-migration/mantad-migration-scrollback'
import type {
  MantadMigrationBlobChunkRequest,
  MantadMigrationBlobChunkResult,
  MantadMigrationBlobDescriptor
} from '../../../../shared/mantad-migration/mantad-migration-blob-transfer'
import {
  abortStagedMantadMigrationCatalogByReferenceDurably,
  abortStagedMantadMigrationCatalogDurably,
  commitStagedMantadMigrationCatalogDurably,
  getMantadMigrationCatalogState,
  stageMantadMigrationCatalogDurably
} from './mantad-migration-catalog-import'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

type MigrationStoreKey =
  | 'stageMantadMigrationCatalog'
  | 'commitStagedMantadMigrationCatalog'
  | 'stageMantadMigrationSnapshotChunk'
  | 'stageMantadMigrationBlobChunk'
  | 'abortStagedMantadMigrationCatalog'
  | 'abortStagedMantadMigrationCatalogByReference'
  | 'getMantadMigrationCatalogState'
  | 'flushPendingOrThrowAsync'

export type RuntimeMantadMigrationImportHost = {
  getStore(): RuntimeStore | null
  requireStore(): RuntimeStore
  catalogCommitted(): void
  hasLiveShells(worktreeId: string): boolean
  canListProcesses(): boolean
  refreshTerminalInventory(): Promise<unknown>
}

/** Imports a workspace catalog migrated from another host, then its terminals' history. */
export class RuntimeMantadMigrationImport {
  private readonly worktreeHasLiveShells = (worktreeId: string): boolean =>
    this.host.hasLiveShells(worktreeId)

  constructor(private readonly host: RuntimeMantadMigrationImportHost) {}

  async stageCatalog(
    manifest: MantadMigrationManifest,
    options: { signal?: AbortSignal } = {}
  ): Promise<MantadMigrationCatalogState> {
    return stageMantadMigrationCatalogDurably({
      store: this.requireMigrationStore('stageMantadMigrationCatalog', 'flushPendingOrThrowAsync'),
      manifest,
      signal: options.signal
    })
  }

  async commitCatalog(
    manifest: MantadMigrationManifest,
    options: {
      signal?: AbortSignal
      expectedBlobs?: readonly MantadMigrationBlobDescriptor[]
    } = {}
  ): Promise<MantadMigrationCatalogState> {
    return commitStagedMantadMigrationCatalogDurably({
      store: this.requireMigrationStore(
        'commitStagedMantadMigrationCatalog',
        'flushPendingOrThrowAsync'
      ),
      manifest,
      signal: options.signal,
      expectedBlobs: options.expectedBlobs,
      worktreeHasLiveShells: this.worktreeHasLiveShells,
      onDurableCommit: () => {
        this.host.catalogCommitted()
      }
    })
  }

  stageSnapshotChunk(
    request: MantadMigrationSnapshotChunkRequest
  ): MantadMigrationSnapshotChunkResult {
    // SAFETY: The virtual Store may differ from the checked Store; preserve its native failure.
    return this.requireMigrationStore('stageMantadMigrationSnapshotChunk')
      .stageMantadMigrationSnapshotChunk!(request)
  }

  stageBlobChunk(request: MantadMigrationBlobChunkRequest): MantadMigrationBlobChunkResult {
    // SAFETY: The virtual Store may differ from the checked Store; preserve its native failure.
    return this.requireMigrationStore('stageMantadMigrationBlobChunk').stageMantadMigrationBlobChunk!(
      request
    )
  }

  async abortCatalog(
    manifest: MantadMigrationManifest,
    options: { signal?: AbortSignal } = {}
  ): Promise<MantadMigrationCatalogAbortResult> {
    return abortStagedMantadMigrationCatalogDurably({
      store: this.requireMigrationStore(
        'abortStagedMantadMigrationCatalog',
        'flushPendingOrThrowAsync'
      ),
      manifest,
      signal: options.signal
    })
  }

  async abortCatalogByReference(
    reference: MantadMigrationCatalogReference,
    options: { signal?: AbortSignal } = {}
  ): Promise<MantadMigrationCatalogReferenceAbortResult> {
    return abortStagedMantadMigrationCatalogByReferenceDurably({
      store: this.requireMigrationStore(
        'abortStagedMantadMigrationCatalogByReference',
        'flushPendingOrThrowAsync'
      ),
      reference,
      signal: options.signal
    })
  }

  getCatalogState(manifest: MantadMigrationManifest): MantadMigrationCatalogState {
    return getMantadMigrationCatalogState({
      store: this.requireMigrationStore('getMantadMigrationCatalogState'),
      manifest,
      worktreeHasLiveShells: this.worktreeHasLiveShells
    })
  }

  /** Install deferred migrated history after host-shell discovery; unanswered inventory retries on the next catalog query. */
  async installPendingShellHistory(): Promise<void> {
    const store = this.host.getStore()
    // Every daemon start calls this; no pending blobs must cost no inventory.
    if (
      !store?.installPendingMantadMigrationReceivedBlobs ||
      !store.hasPendingMantadMigrationShellHistory?.()
    ) {
      return
    }
    // Inventory first to find restart-surviving shells; real worktrees preserve their restored orchestration receipts.
    if (this.host.canListProcesses() && !(await this.host.refreshTerminalInventory())) {
      console.warn('[mantad-migration] shell history waits: the terminal inventory did not answer')
      return
    }
    store.installPendingMantadMigrationReceivedBlobs({
      worktreeHasLiveShells: this.worktreeHasLiveShells
    })
  }

  /** A worktree's last shell may just have ended, freeing its history to be installed. */
  installDeferredShellHistory(worktreeId: string): void {
    try {
      this.host.getStore()?.installDeferredMantadMigrationShellHistory?.(worktreeId, {
        worktreeHasLiveShells: this.worktreeHasLiveShells
      })
    } catch (error) {
      console.error('[mantad-migration] installing deferred shell history failed:', error)
    }
  }

  // Check the captured Store, not a potentially different virtual return.
  private requireMigrationStore(...methods: MigrationStoreKey[]): RuntimeStore {
    const store = this.host.getStore()
    if (!store || methods.some((method) => typeof store[method] !== 'function')) {
      throw new Error('runtime_unavailable')
    }
    return this.host.requireStore()
  }
}
