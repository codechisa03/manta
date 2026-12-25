// Commit receipts remain authoritative indefinitely; abandoned stages expire.
import { MAX_MANTAD_MIGRATION_IMPORT_RECEIPTS } from '../../../../shared/mantad-migration/mantad-migration-manifest-validation'
import type {
  MantadMigrationImportReceipt,
  MantadMigrationManifest
} from '../../../../shared/mantad-migration/mantad-migration-manifest'
import { MAX_MANTAD_MIGRATION_EVICTED_RECEIPTS } from '../../../../shared/mantad-migration/mantad-migration-evicted-receipts'
import type { PersistedState } from '../../../../shared/manta-profiles/persisted-state-types'
import type { StoreRuntimeState } from '../../loading-store/store-runtime-state'
import {
  mantadMigrationStagingKey,
  type MantadMigrationRequestIdentity
} from '../blob-transfer/mantad-migration-staged-file'

// Allow a week for clients that went offline mid-move.
export const MANTAD_MIGRATION_STAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000

export function findMantadMigrationImportReceipt(
  state: PersistedState,
  manifest: MantadMigrationManifest
): MantadMigrationImportReceipt | undefined {
  const receipt = state.mantadMigrationImportReceipts?.find(
    (entry) => entry.migrationId === manifest.migrationId
  )
  if (receipt) {
    return receipt
  }
  const evicted = state.mantadMigrationEvictedReceipts?.find(
    (entry) => entry.migrationId === manifest.migrationId
  )
  // Rebuild the remaining receipt fields from the manifest.
  return evicted
    ? {
        version: manifest.version,
        migrationId: evicted.migrationId,
        manifestSha256: evicted.manifestSha256,
        source: structuredClone(manifest.source),
        importedAt: evicted.importedAt,
        repositoryIds: manifest.payload.repositories.map((repo) => repo.id),
        projectGroupIds: manifest.payload.projectGroups.map((group) => group.id),
        folderWorkspaceIds: manifest.payload.folderWorkspaces.map((workspace) => workspace.id)
      }
    : undefined
}

/** Compact evicted receipts without losing proof of commit. */
export function recordMantadMigrationImportReceipt(
  state: PersistedState,
  receipt: MantadMigrationImportReceipt
): void {
  const receipts = [...(state.mantadMigrationImportReceipts ?? []), receipt]
  const overflow = receipts.length - MAX_MANTAD_MIGRATION_IMPORT_RECEIPTS
  if (overflow > 0) {
    state.mantadMigrationEvictedReceipts = [
      ...(state.mantadMigrationEvictedReceipts ?? []),
      ...receipts.slice(0, overflow).map(({ migrationId, manifestSha256, importedAt }) => ({
        migrationId,
        manifestSha256,
        importedAt
      }))
    ].slice(-MAX_MANTAD_MIGRATION_EVICTED_RECEIPTS)
  }
  state.mantadMigrationImportReceipts = receipts.slice(-MAX_MANTAD_MIGRATION_IMPORT_RECEIPTS)
}

export function isLiveMantadMigrationStage(stagedAt: string, now: number): boolean {
  return now - Date.parse(stagedAt) < MANTAD_MIGRATION_STAGE_TTL_MS
}

export function expireMantadMigrationStages(state: PersistedState, now: number): boolean {
  const staged = state.mantadMigrationStagedCatalogs ?? []
  const live = staged.filter((entry) => isLiveMantadMigrationStage(entry.stagedAt, now))
  if (live.length === staged.length) {
    return false
  }
  state.mantadMigrationStagedCatalogs = live
  return true
}

export type MantadMigrationCommitGenerationRuntime = Pick<
  StoreRuntimeState,
  'writeGeneration' | 'lastDurableWriteGeneration' | 'mantadMigrationCommitWriteGenerations'
>

/** Call right after the commit's `scheduleSave`; `generationBefore` is read just before it. */
export function recordMantadMigrationCommitWriteGeneration(
  runtime: MantadMigrationCommitGenerationRuntime,
  migration: MantadMigrationRequestIdentity,
  generationBefore: number
): void {
  // Suppressed saves never advance generation; only a disk-loaded receipt can prove durability.
  runtime.mantadMigrationCommitWriteGenerations.set(
    mantadMigrationStagingKey(migration),
    runtime.writeGeneration > generationBefore ? runtime.writeGeneration : Number.POSITIVE_INFINITY
  )
}

/** Require disk durability before consuming blobs a restart might need to retry. */
export function isMantadMigrationCommitDurable(
  runtime: MantadMigrationCommitGenerationRuntime,
  migration: MantadMigrationRequestIdentity
): boolean {
  const key = mantadMigrationStagingKey(migration)
  const required = runtime.mantadMigrationCommitWriteGenerations.get(key)
  if (required === undefined) {
    return true
  }
  if (runtime.lastDurableWriteGeneration < required) {
    return false
  }
  runtime.mantadMigrationCommitWriteGenerations.delete(key)
  return true
}
