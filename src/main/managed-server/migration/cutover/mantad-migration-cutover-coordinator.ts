/** Keep source authority until durable destination commit. Verify the fenced export before stage/commit; resolve lost replies by catalog reads and persist journal transitions before returning. Never release a committed destination. */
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
  MantadMigrationBlobChunkResult
} from '../../../../shared/mantad-migration/mantad-migration-blob-transfer'
import type {
  MantadMigrationSourceCutover,
  MantadMigrationSourceCutoverPhase
} from '../../../../shared/mantad-migration/mantad-migration-source-cutover'
import { resolveDurableMantadCatalogMutation } from './mantad-catalog-durable-mutation'
import { MANTAD_MIGRATION_DESTINATION_UNSUPPORTED } from '../catalog/mantad-migration-request'
import { mantadMigrationRequestFits } from '../catalog/mantad-migration-request-budget'
import { computeMantadMigrationManifestSha256 } from '../../../mantad/migration/mantad-migration-manifest-digest'
import {
  listMantadMigrationSourceCutovers,
  writeMantadMigrationSourceCutover
} from '../../../persistence/migrating-mantad-catalog/cutover-journals/mantad-migration-cutover-journal'
import type { MantadMigrationSourceCutoverPort } from './mantad-migration-source'
import {
  transferMantadMigrationSnapshots,
  type MantadMigrationSnapshotSource
} from '../transfers/mantad-migration-snapshot-coordinator'
import {
  exportedMantadMigrationBlobSource,
  transferMantadMigrationBlobs
} from '../transfers/mantad-migration-blob-coordinator'
import type { MantadMigrationExportedBlob } from '../../../persistence/migrating-mantad-catalog/source/catalog/mantad-migration-manifest-export'
import type { MantadMigrationPreflightStore } from '../../../ssh/targets/ssh-target-mantad-preflight'
import { sshRelayMigrationCutoverPort } from '../../../ssh/migration-source/mantad-migration-ssh-relay-source'
import type { SshTargetMantadClaims } from '../../../ssh/targets/ssh-target-mantad-claims'

export type MantadMigrationDestinationCatalog = {
  readState: (manifest: MantadMigrationManifest) => Promise<MantadMigrationCatalogState>
  stage: (manifest: MantadMigrationManifest) => Promise<MantadMigrationCatalogState>
  commit: (manifest: MantadMigrationManifest) => Promise<MantadMigrationCatalogState>
  abort: (manifest: MantadMigrationManifest) => Promise<MantadMigrationCatalogAbortResult>
  /** Use identity-only abort when the journal's full manifest cannot fit a request. */
  abortByReference: (
    manifest: MantadMigrationCatalogReference
  ) => Promise<MantadMigrationCatalogReferenceAbortResult>
  stageChunk: (
    request: MantadMigrationSnapshotChunkRequest
  ) => Promise<MantadMigrationSnapshotChunkResult>
  /** Read fresh before blobs are sent: each blob kind needs its own capability. */
  readCapabilities: () => Promise<readonly string[]>
  stageBlobChunk: (
    request: MantadMigrationBlobChunkRequest
  ) => Promise<MantadMigrationBlobChunkResult>
}

export type MantadMigrationCutoverContext = {
  userDataPath: string
  store: MantadMigrationPreflightStore & MantadMigrationSnapshotSource
  claims: SshTargetMantadClaims
  destination: MantadMigrationDestinationCatalog
  /** Rebuild copied stores for each check so concurrent edits remain visible. */
  freshSource?: () => MantadMigrationPreflightStore
  /** The fenced source; defaults to the relay-era SSH target the journal names. */
  source?: MantadMigrationSourceCutoverPort
  now?: () => Date
}

function cutoverSource(context: MantadMigrationCutoverContext): MantadMigrationSourceCutoverPort {
  return context.source ?? sshRelayMigrationCutoverPort(context)
}

export async function stageMantadMigrationDestination(
  context: MantadMigrationCutoverContext,
  migrationId: string
): Promise<MantadMigrationSourceCutover> {
  let cutover = requireCutover(context.userDataPath, migrationId)
  if (cutover.phase === 'destination-committed' || cutover.phase === 'source-retired') {
    return cutover
  }
  const blobs = assertSourceUnchanged(context, cutover)
  const { destination } = context
  const read = await destination.readState(cutover.manifest)
  const state =
    read.state === 'committed'
      ? await confirmDurableCommit(destination, cutover.manifest)
      : await resolveDurableMantadCatalogMutation(
          () => destination.stage(cutover.manifest),
          () => destination.readState(cutover.manifest),
          (observed) => observed.state !== 'absent'
        )
  cutover = recordObservedState(context, cutover, state)
  if (state.state === 'staged') {
    await transferMantadMigrationSnapshots({
      source: context.store,
      manifest: cutover.manifest,
      state,
      destination: { readState: destination.readState, stageChunk: destination.stageChunk }
    })
    await transferMantadMigrationBlobs({
      source: exportedMantadMigrationBlobSource(blobs),
      manifest: cutover.manifest,
      blobs: blobs.map((blob) => blob.descriptor),
      destination: {
        readCapabilities: destination.readCapabilities,
        readState: destination.readState,
        stageChunk: destination.stageBlobChunk
      }
    })
  }
  return cutover
}

export async function commitMantadMigrationDestination(
  context: MantadMigrationCutoverContext,
  migrationId: string
): Promise<MantadMigrationSourceCutover> {
  const staged = await stageMantadMigrationDestination(context, migrationId)
  if (staged.phase !== 'destination-staged') {
    return staged
  }
  assertSourceUnchanged(context, staged)
  const { destination } = context
  // A lost commit reply may hide success; catalog read decides the next step.
  const state = await resolveDurableMantadCatalogMutation(
    () => destination.commit(staged.manifest),
    () => destination.readState(staged.manifest),
    (observed) => observed.state === 'committed'
  )
  if (state.state !== 'committed') {
    throw new Error(`mantad_migration_commit_not_committed:${state.state}`)
  }
  return recordObservedState(context, staged, state)
}

export type MantadMigrationAbortResult =
  | { outcome: 'released'; evidence: 'catalog-absent' | 'destination-unsupported' }
  | { outcome: 'refused'; code: string; reason: string }

/** Release only on proven destination absence; default drops journal/fence, while delta moves retain the fence. */
export async function abortMantadMigrationCutover(
  context: MantadMigrationCutoverContext,
  migrationId: string,
  release: (cutover: MantadMigrationSourceCutover) => Promise<void> = (cutover) =>
    cutoverSource(context).releaseFence(cutover)
): Promise<MantadMigrationAbortResult> {
  const cutover = requireCutover(context.userDataPath, migrationId)
  if (cutover.phase === 'destination-committed' || cutover.phase === 'source-retired') {
    return committedRefusal()
  }
  const { destination } = context
  // Older journals can hold oversized manifests, and rolled-back builds drop unknown fields from newer manifests;
  // identity-only abort must still release them.
  if (
    !mantadMigrationRequestFits({ manifest: cutover.manifest }) ||
    !manifestDigestMatches(cutover.manifest)
  ) {
    const aborted = await destination.abortByReference(cutover.manifest)
    if (aborted.state === 'committed') {
      return committedRefusal()
    }
    await release(cutover)
    return { outcome: 'released', evidence: 'catalog-absent' }
  }
  let state: MantadMigrationCatalogState
  try {
    state = await destination.readState(cutover.manifest)
  } catch (error) {
    // Unsupported proves absence only before any stage could have landed.
    if (isDestinationUnsupported(error) && cutover.phase === 'source-fenced') {
      await release(cutover)
      return { outcome: 'released', evidence: 'destination-unsupported' }
    }
    throw error
  }
  if (state.state !== 'committed') {
    state = await abortWithRecovery(destination, cutover.manifest)
  }
  if (state.state === 'committed') {
    recordObservedState(context, cutover, await confirmDurableCommit(destination, cutover.manifest))
    return committedRefusal()
  }
  if (state.state !== 'absent') {
    throw new Error(`mantad_migration_abort_not_absent:${state.state}`)
  }
  await release(cutover)
  return { outcome: 'released', evidence: 'catalog-absent' }
}

/** Committed reads may be unflushed memory; require the idempotent commit acknowledgement to prove durability. */
export async function confirmDurableCommit(
  destination: MantadMigrationDestinationCatalog,
  manifest: MantadMigrationManifest
): Promise<MantadMigrationCatalogState> {
  const state = await destination.commit(manifest)
  if (state.state !== 'committed') {
    throw new Error(`mantad_migration_commit_not_committed:${state.state}`)
  }
  return state
}

function assertSourceUnchanged(
  context: MantadMigrationCutoverContext,
  cutover: MantadMigrationSourceCutover
): MantadMigrationExportedBlob[] {
  return cutoverSource(context).verifyFence(cutover)
}

/** Persist observed state before returning. */
function recordObservedState(
  context: MantadMigrationCutoverContext,
  cutover: MantadMigrationSourceCutover,
  state: MantadMigrationCatalogState
): MantadMigrationSourceCutover {
  if (state.state === 'absent') {
    throw new Error('mantad_migration_destination_catalog_absent')
  }
  if (
    state.migrationId !== cutover.migrationId ||
    state.manifestSha256 !== cutover.manifestSha256
  ) {
    throw new Error('mantad_migration_destination_state_mismatch')
  }
  if (
    state.state === 'committed' &&
    (state.receipt.migrationId !== cutover.migrationId ||
      state.receipt.manifestSha256 !== cutover.manifestSha256)
  ) {
    throw new Error('mantad_migration_destination_receipt_mismatch')
  }
  const phase: MantadMigrationSourceCutoverPhase =
    state.state === 'committed' ? 'destination-committed' : 'destination-staged'
  if (phase === cutover.phase) {
    return cutover
  }
  if (cutover.phase === 'destination-committed' || cutover.phase === 'source-retired') {
    // Never regress a proven commit.
    return cutover
  }
  const next: MantadMigrationSourceCutover = {
    ...cutover,
    phase,
    updatedAt: (context.now ?? (() => new Date()))().toISOString()
  }
  writeMantadMigrationSourceCutover(context.userDataPath, next)
  return next
}

/** Aborts staging; a failed abort is decided by a re-read, never assumed. */
export async function abortWithRecovery(
  destination: MantadMigrationDestinationCatalog,
  manifest: MantadMigrationManifest
): Promise<MantadMigrationCatalogState> {
  try {
    return await destination.abort(manifest)
  } catch (abortError) {
    try {
      const observed = await destination.readState(manifest)
      if (observed.state === 'committed') {
        return observed
      }
      if (observed.state === 'absent') {
        // Absent reads may predate flush; repeat abort to prove durable absence.
        return await destination.abort(manifest)
      }
    } catch {
      // Keep the original failure and fence while abort remains unverifiable.
    }
    throw abortError
  }
}

function requireCutover(userDataPath: string, migrationId: string): MantadMigrationSourceCutover {
  const cutover = listMantadMigrationSourceCutovers(userDataPath).find(
    (entry) => entry.migrationId === migrationId
  )
  if (!cutover) {
    throw new Error('mantad_migration_source_cutover_not_found')
  }
  return cutover
}

function committedRefusal(): MantadMigrationAbortResult {
  return {
    outcome: 'refused',
    code: 'mantad_migration_committed_source_cannot_be_released',
    reason: 'This host’s Manta server already holds this migration; it can only move forward.'
  }
}

function manifestDigestMatches(manifest: MantadMigrationManifest): boolean {
  const { manifestSha256, ...unsigned } = manifest
  return computeMantadMigrationManifestSha256(unsigned) === manifestSha256
}

function isDestinationUnsupported(error: unknown): boolean {
  return error instanceof Error && error.message === MANTAD_MIGRATION_DESTINATION_UNSUPPORTED
}
