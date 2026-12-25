import { MAX_MANTAD_MIGRATION_STAGED_CATALOGS } from '../../../shared/mantad-migration/mantad-migration-staged-catalog-validation'
import { MANTAD_CATALOG_COMMIT_DOMAINS } from './catalog-commit/mantad-catalog-commit-domains'
import { MANTAD_MIGRATION_MANIFEST_VERSION } from '../../../shared/mantad-migration/mantad-migration-manifest-validation'
import type {
  MantadMigrationCatalogAbortResult,
  MantadMigrationCatalogReference,
  MantadMigrationCatalogReferenceAbortResult,
  MantadMigrationCatalogState,
  MantadMigrationImportReceipt,
  MantadMigrationManifest
} from '../../../shared/mantad-migration/mantad-migration-manifest'
import type {
  MantadMigrationSnapshotChunkRequest,
  MantadMigrationSnapshotChunkResult
} from '../../../shared/mantad-migration/mantad-migration-scrollback'
import type {
  MantadMigrationBlobChunkRequest,
  MantadMigrationBlobChunkResult,
  MantadMigrationBlobDescriptor
} from '../../../shared/mantad-migration/mantad-migration-blob-transfer'
import type { RepoLifecycleOperations } from '../loading-store/project-catalog/repo-lifecycle-operations'
import type { StoreRuntimeState } from '../loading-store/store-runtime-state'

import { scheduleSave } from '../loading-store/profile-writing/write-scheduling'
import type { WriteSchedulingOperations } from '../loading-store/profile-writing/write-scheduling'
import {
  applyPreparedMantadMigrationCatalog,
  assertMantadMigrationReceiptMatchesManifest,
  assertSameMantadMigrationManifest,
  prepareMantadMigrationCatalog,
  type PreparedMantadMigrationCatalog
} from './catalog-commit/mantad-catalog-records'
import {
  expireMantadMigrationStages,
  findMantadMigrationImportReceipt,
  isLiveMantadMigrationStage,
  recordMantadMigrationCommitWriteGeneration,
  recordMantadMigrationImportReceipt,
  type MantadMigrationCommitGenerationRuntime
} from './catalog-commit/mantad-catalog-receipt-ledger'
import {
  abortMantadMigrationSnapshots,
  assertMantadMigrationSnapshotsReady,
  commitMantadMigrationSnapshots,
  inspectMantadMigrationSnapshotUploads,
  pruneMantadMigrationSnapshotStaging,
  stageMantadMigrationSnapshotChunk
} from './terminal-history/mantad-scrollback-snapshot-transfer'
import {
  abortMantadMigrationBlobs,
  assertMantadMigrationBlobSetMatches,
  assertMantadMigrationBlobsReady,
  commitMantadMigrationBlobs,
  inspectMantadMigrationBlobUploads,
  pruneMantadMigrationBlobStaging,
  stageMantadMigrationBlobChunk
} from './blob-transfer/mantad-migration-blob-staging'
import { withStagedAutomationRunHistory } from './catalog-commit/mantad-staged-automation-run-history'
import { assertMantadMigrationBlobContentsValid } from './blob-transfer/mantad-migration-blob-installers'
import {
  abortMantadMigrationCatalogByReference,
  committedMigrations,
  stagedManifests
} from './catalog-commit/mantad-catalog-reference-abort'

type MantadCatalogImportRuntime = MantadMigrationCommitGenerationRuntime &
  Pick<StoreRuntimeState, 'state' | 'terminalScrollbackSnapshotStorage' | 'mantadMigrationBlobRoot'>

const mantadCatalogImportContext = Symbol('MantadCatalogImportPersistence')
type MantadCatalogImportContext = {
  runtime: MantadCatalogImportRuntime
  repos: RepoLifecycleOperations
  scheduling: WriteSchedulingOperations
}

// Manifests arrive parsed; the RPC boundary verified the digest over the bytes as sent.

export class MantadCatalogImportPersistence {
  readonly [mantadCatalogImportContext]: MantadCatalogImportContext

  constructor(
    runtime: MantadCatalogImportRuntime,
    repos: RepoLifecycleOperations,
    scheduling: WriteSchedulingOperations
  ) {
    this[mantadCatalogImportContext] = { runtime, repos, scheduling }
  }

  stageMantadMigrationCatalog(
    manifest: MantadMigrationManifest,
    options: { now?: () => Date } = {}
  ): MantadMigrationCatalogState {
    const context = this[mantadCatalogImportContext]
    const now = options.now ?? (() => new Date())
    if (expireMantadMigrationStages(context.runtime.state, now().getTime())) {
      scheduleSave(context.scheduling, ['mantadMigrationStagedCatalogs'])
    }
    pruneMantadMigrationSnapshotStaging(
      stagedManifests(context.runtime.state),
      context.runtime.terminalScrollbackSnapshotStorage
    )
    pruneMantadMigrationBlobStaging(
      stagedManifests(context.runtime.state),
      committedMigrations(context.runtime.state),
      context.runtime.mantadMigrationBlobRoot
    )
    const current = migrationCatalogState(context.runtime, manifest)
    if (current.state === 'committed') {
      return current
    }
    prepareMantadMigrationCatalog(manifest, context.runtime.state)
    if (current.state === 'staged') {
      return current
    }
    const staged = context.runtime.state.mantadMigrationStagedCatalogs ?? []
    if (staged.length >= MAX_MANTAD_MIGRATION_STAGED_CATALOGS) {
      throw new Error('mantad_migration_staging_capacity_exceeded')
    }
    const stagedAt = now().toISOString()
    context.runtime.state.mantadMigrationStagedCatalogs = [
      ...staged,
      {
        version: MANTAD_MIGRATION_MANIFEST_VERSION,
        manifest: structuredClone(manifest),
        stagedAt
      }
    ]
    scheduleSave(context.scheduling, ['mantadMigrationStagedCatalogs'])
    return stagedCatalogState(manifest, stagedAt, context.runtime)
  }

  stageMantadMigrationSnapshotChunk(
    request: MantadMigrationSnapshotChunkRequest
  ): MantadMigrationSnapshotChunkResult {
    const context = this[mantadCatalogImportContext]
    return stageMantadMigrationSnapshotChunk({
      stagedManifest:
        stagedManifests(context.runtime.state).find(
          (manifest) => manifest.migrationId === request.migrationId
        ) ?? null,
      storage: context.runtime.terminalScrollbackSnapshotStorage,
      request
    })
  }

  stageMantadMigrationBlobChunk(
    request: MantadMigrationBlobChunkRequest
  ): MantadMigrationBlobChunkResult {
    const context = this[mantadCatalogImportContext]
    return stageMantadMigrationBlobChunk({
      stagedManifest:
        stagedManifests(context.runtime.state).find(
          (manifest) => manifest.migrationId === request.migrationId
        ) ?? null,
      root: context.runtime.mantadMigrationBlobRoot,
      request
    })
  }

  /** Omitted expectedBlobs preserves older senders' commit behavior. */
  commitStagedMantadMigrationCatalog(
    manifest: MantadMigrationManifest,
    options: { now?: () => Date; expectedBlobs?: readonly MantadMigrationBlobDescriptor[] } = {}
  ): MantadMigrationCatalogState {
    const context = this[mantadCatalogImportContext]
    const current = migrationCatalogState(context.runtime, manifest)
    if (current.state === 'committed') {
      return current
    }
    if (current.state !== 'staged') {
      throw new Error('mantad_migration_catalog_not_staged')
    }
    const blobRoot = context.runtime.mantadMigrationBlobRoot
    assertMantadMigrationSnapshotsReady(manifest, context.runtime.terminalScrollbackSnapshotStorage)
    if (options.expectedBlobs) {
      assertMantadMigrationBlobSetMatches(manifest, blobRoot, options.expectedBlobs)
    }
    assertMantadMigrationBlobsReady(manifest, blobRoot)
    assertMantadMigrationBlobContentsValid(manifest, blobRoot)
    const prepared = prepareMantadMigrationCatalog(
      withStagedAutomationRunHistory(manifest, blobRoot),
      context.runtime.state
    )
    commitMantadMigrationSnapshots(manifest, context.runtime.terminalScrollbackSnapshotStorage)
    commitMantadMigrationBlobs(manifest, blobRoot)
    const receipt = commitPreparedCatalog(context, manifest, prepared, options.now)
    const generationBefore = context.runtime.writeGeneration
    scheduleSave(context.scheduling, MANTAD_CATALOG_COMMIT_DOMAINS)
    recordMantadMigrationCommitWriteGeneration(context.runtime, manifest, generationBefore)
    return committedCatalogState(receipt)
  }

  abortStagedMantadMigrationCatalog(
    manifest: MantadMigrationManifest
  ): MantadMigrationCatalogAbortResult {
    const context = this[mantadCatalogImportContext]
    const current = migrationCatalogState(context.runtime, manifest)
    if (current.state === 'committed' || current.state === 'absent') {
      return { ...current, aborted: false }
    }
    // Staged rows are dormant and unreferenced outside this stage.
    context.runtime.state.mantadMigrationStagedCatalogs = (
      context.runtime.state.mantadMigrationStagedCatalogs ?? []
    ).filter((entry) => entry.manifest.migrationId !== manifest.migrationId)
    abortMantadMigrationSnapshots(manifest, context.runtime.terminalScrollbackSnapshotStorage)
    abortMantadMigrationBlobs(manifest, context.runtime.mantadMigrationBlobRoot)
    scheduleSave(context.scheduling, ['mantadMigrationStagedCatalogs'])
    return { ...absentCatalogState(manifest), aborted: true }
  }

  /** Use the stored manifest when the source cannot send one. */
  abortStagedMantadMigrationCatalogByReference(
    reference: MantadMigrationCatalogReference
  ): MantadMigrationCatalogReferenceAbortResult {
    return abortMantadMigrationCatalogByReference(
      this[mantadCatalogImportContext].runtime.state,
      reference,
      (manifest) => this.abortStagedMantadMigrationCatalog(manifest)
    )
  }

  getMantadMigrationCatalogState(manifest: MantadMigrationManifest): MantadMigrationCatalogState {
    const context = this[mantadCatalogImportContext]
    return migrationCatalogState(context.runtime, manifest)
  }

  hasStagedMantadMigrationCatalog(now: number = Date.now()): boolean {
    return (this[mantadCatalogImportContext].runtime.state.mantadMigrationStagedCatalogs ?? []).some(
      (entry) => isLiveMantadMigrationStage(entry.stagedAt, now)
    )
  }
}

function commitPreparedCatalog(
  context: MantadCatalogImportContext,
  manifest: MantadMigrationManifest,
  prepared: PreparedMantadMigrationCatalog,
  now?: () => Date
): MantadMigrationImportReceipt {
  applyPreparedMantadMigrationCatalog(prepared, context.runtime.state, context.repos)
  const receipt: MantadMigrationImportReceipt = {
    version: MANTAD_MIGRATION_MANIFEST_VERSION,
    migrationId: manifest.migrationId,
    manifestSha256: manifest.manifestSha256,
    source: structuredClone(manifest.source),
    importedAt: (now ?? (() => new Date()))().toISOString(),
    repositoryIds: prepared.repositories.map((repo) => repo.id),
    projectGroupIds: prepared.projectGroups.map((group) => group.id),
    folderWorkspaceIds: prepared.folderWorkspaces.map((workspace) => workspace.id)
  }
  context.runtime.state.mantadMigrationStagedCatalogs = (
    context.runtime.state.mantadMigrationStagedCatalogs ?? []
  ).filter((entry) => entry.manifest.migrationId !== manifest.migrationId)
  recordMantadMigrationImportReceipt(context.runtime.state, receipt)
  return receipt
}

function migrationCatalogState(
  runtime: MantadCatalogImportRuntime,
  manifest: MantadMigrationManifest
): MantadMigrationCatalogState {
  const { state } = runtime
  const receipt = findMantadMigrationImportReceipt(state, manifest)
  if (receipt) {
    assertCommittedReceipt(receipt, manifest)
    return committedCatalogState(receipt)
  }
  const staged = state.mantadMigrationStagedCatalogs?.find(
    (entry) => entry.manifest.migrationId === manifest.migrationId
  )
  if (!staged) {
    return absentCatalogState(manifest)
  }
  assertSameMantadMigrationManifest(staged.manifest, manifest)
  return stagedCatalogState(manifest, staged.stagedAt, runtime)
}

// A committed receipt stays authoritative even after live rows and snapshots change.
function assertCommittedReceipt(
  receipt: MantadMigrationImportReceipt,
  manifest: MantadMigrationManifest
): void {
  if (receipt.manifestSha256 !== manifest.manifestSha256) {
    throw new Error('mantad_migration_id_reused_with_different_manifest')
  }
  assertMantadMigrationReceiptMatchesManifest(receipt, manifest)
}

function absentCatalogState(manifest: MantadMigrationManifest): MantadMigrationCatalogState {
  return {
    state: 'absent',
    migrationId: manifest.migrationId,
    manifestSha256: manifest.manifestSha256
  }
}

function stagedCatalogState(
  manifest: MantadMigrationManifest,
  stagedAt: string,
  runtime: MantadCatalogImportRuntime
): MantadMigrationCatalogState {
  const snapshotUploads = inspectMantadMigrationSnapshotUploads(
    manifest,
    runtime.terminalScrollbackSnapshotStorage
  )
  // Omit absent uploads to preserve older hosts' response shape.
  const blobUploads = inspectMantadMigrationBlobUploads(manifest, runtime.mantadMigrationBlobRoot)
  return {
    state: 'staged',
    migrationId: manifest.migrationId,
    manifestSha256: manifest.manifestSha256,
    stagedAt,
    ...(snapshotUploads ? { snapshotUploads } : {}),
    ...(blobUploads ? { blobUploads } : {})
  }
}

function committedCatalogState(receipt: MantadMigrationImportReceipt): MantadMigrationCatalogState {
  return {
    state: 'committed',
    migrationId: receipt.migrationId,
    manifestSha256: receipt.manifestSha256,
    receipt: structuredClone(receipt)
  }
}
