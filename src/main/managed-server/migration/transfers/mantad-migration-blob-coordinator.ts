/** Check every blob kind against destination capabilities before uploading. Resume from staged offsets and confirm lost acknowledgements by re-reading state; never assume delivery or silently omit unsupported data. */
import {
  MANTAD_MIGRATION_BLOB_CHUNK_BYTES,
  type MantadMigrationBlobChunkRequest,
  type MantadMigrationBlobChunkResult,
  type MantadMigrationBlobDescriptor,
  assertMantadMigrationBlobSet,
  findUnsupportedMigrationBlobKind,
  mantadMigrationBlobIdentity,
  mantadMigrationBlobKindUnsupportedBlocker,
  sameMantadMigrationBlob
} from '../../../../shared/mantad-migration/mantad-migration-blob-transfer'
import type {
  MantadMigrationCatalogState,
  MantadMigrationManifest
} from '../../../../shared/mantad-migration/mantad-migration-manifest'

export type MantadMigrationBlobSource = {
  /** Return the descriptor's exact hashed bytes at offset, up to maxBytes. */
  readChunk: (
    descriptor: MantadMigrationBlobDescriptor,
    offset: number,
    maxBytes: number
  ) => Promise<Buffer>
}

export type MantadMigrationBlobDestination = {
  readCapabilities: () => Promise<readonly string[]>
  readState: (manifest: MantadMigrationManifest) => Promise<MantadMigrationCatalogState>
  stageChunk: (request: MantadMigrationBlobChunkRequest) => Promise<MantadMigrationBlobChunkResult>
}

/** Serve exported bytes, refusing any descriptor they were not exported as. */
export function exportedMantadMigrationBlobSource(
  blobs: readonly { descriptor: MantadMigrationBlobDescriptor; bytes: Buffer }[]
): MantadMigrationBlobSource {
  return {
    readChunk: async (descriptor, offset, maxBytes) => {
      const blob = blobs.find((entry) => sameMantadMigrationBlob(entry.descriptor, descriptor))
      if (!blob) {
        throw new Error(`mantad_migration_source_blob_changed:${descriptor.blobKind}`)
      }
      return blob.bytes.subarray(offset, offset + maxBytes)
    }
  }
}

type MantadMigrationBlobTransfer = {
  source: MantadMigrationBlobSource
  manifest: MantadMigrationManifest
  blobs: readonly MantadMigrationBlobDescriptor[]
  destination: MantadMigrationBlobDestination
}

type StagedCatalogState = Extract<MantadMigrationCatalogState, { state: 'staged' }>

export async function transferMantadMigrationBlobs(
  transfer: MantadMigrationBlobTransfer
): Promise<void> {
  if (transfer.blobs.length === 0) {
    return
  }
  assertMantadMigrationBlobSet(transfer.blobs)
  const unsupported = findUnsupportedMigrationBlobKind(
    transfer.blobs,
    await transfer.destination.readCapabilities()
  )
  if (unsupported) {
    throw new Error(mantadMigrationBlobKindUnsupportedBlocker(unsupported))
  }
  const offsets = receivedOffsets(transfer, await readStagedState(transfer))
  for (const blob of transfer.blobs) {
    let offset = offsets.get(mantadMigrationBlobIdentity(blob)) ?? 0
    while (offset < blob.byteLength) {
      const bytes = await transfer.source.readChunk(
        blob,
        offset,
        Math.min(MANTAD_MIGRATION_BLOB_CHUNK_BYTES, blob.byteLength - offset)
      )
      if (
        bytes.length === 0 ||
        bytes.length > MANTAD_MIGRATION_BLOB_CHUNK_BYTES ||
        offset + bytes.length > blob.byteLength
      ) {
        throw new Error(`mantad_migration_source_blob_changed:${blob.blobKind}`)
      }
      const request: MantadMigrationBlobChunkRequest = {
        migrationId: transfer.manifest.migrationId,
        manifestSha256: transfer.manifest.manifestSha256,
        blob: { ...blob },
        offset,
        bytesBase64: bytes.toString('base64')
      }
      offset = await stageChunkWithRecovery(transfer, request, offset + bytes.length)
    }
  }
  assertAllReceived(transfer, await readStagedState(transfer))
}

async function readStagedState(transfer: MantadMigrationBlobTransfer): Promise<StagedCatalogState> {
  const state = await transfer.destination.readState(transfer.manifest)
  if (state.state !== 'staged') {
    throw new Error('mantad_migration_blob_catalog_not_staged')
  }
  return state
}

function receivedOffsets(
  transfer: MantadMigrationBlobTransfer,
  state: StagedCatalogState
): Map<string, number> {
  const wanted = new Map(transfer.blobs.map((blob) => [mantadMigrationBlobIdentity(blob), blob]))
  const offsets = new Map<string, number>()
  for (const upload of state.blobUploads ?? []) {
    const blob = wanted.get(mantadMigrationBlobIdentity(upload))
    // A reused key with different bytes is another capture; restaging would mix them.
    if (!blob || !sameMantadMigrationBlob(blob, upload)) {
      throw new Error(`mantad_migration_blob_descriptor_conflict:${upload.blobKind}`)
    }
    offsets.set(mantadMigrationBlobIdentity(upload), upload.receivedBytes)
  }
  return offsets
}

function assertAllReceived(transfer: MantadMigrationBlobTransfer, state: StagedCatalogState): void {
  const received = receivedOffsets(transfer, state)
  for (const blob of transfer.blobs) {
    if (received.get(mantadMigrationBlobIdentity(blob)) !== blob.byteLength) {
      throw new Error(`mantad_migration_blob_transfer_incomplete:${blob.blobKind}`)
    }
  }
}

async function stageChunkWithRecovery(
  transfer: MantadMigrationBlobTransfer,
  request: MantadMigrationBlobChunkRequest,
  expectedOffset: number
): Promise<number> {
  try {
    const result = await transfer.destination.stageChunk(request)
    if (result.receivedBytes !== expectedOffset) {
      throw new Error('mantad_migration_blob_ack_invalid')
    }
    return result.receivedBytes
  } catch (error) {
    try {
      const observed = await transfer.destination.readState(transfer.manifest)
      const received =
        observed.state === 'staged'
          ? observed.blobUploads?.find(
              (entry) =>
                mantadMigrationBlobIdentity(entry) === mantadMigrationBlobIdentity(request.blob)
            )?.receivedBytes
          : undefined
      if (received === expectedOffset) {
        return received
      }
    } catch {
      // Unverifiable chunks retain the original failure.
    }
    throw error
  }
}
