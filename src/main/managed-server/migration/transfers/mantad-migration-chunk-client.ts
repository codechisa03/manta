import { parseMantadMigrationSnapshotChunkResult } from '../../../../shared/mantad-migration/mantad-migration-scrollback'
import type {
  MantadMigrationSnapshotChunkRequest,
  MantadMigrationSnapshotChunkResult
} from '../../../../shared/mantad-migration/mantad-migration-scrollback'

import {
  findUnsupportedMigrationBlobKind,
  mantadMigrationBlobKindUnsupportedBlocker,
  parseMantadMigrationBlobChunkResult
} from '../../../../shared/mantad-migration/mantad-migration-blob-transfer'

import type {
  MantadMigrationBlobChunkRequest,
  MantadMigrationBlobChunkResult
} from '../../../../shared/mantad-migration/mantad-migration-blob-transfer'

import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import type { CatalogRequestOptions } from '../catalog/mantad-migration-request'
import { sendSupportedMigrationRequest } from '../catalog/mantad-migration-request'

export async function stageRemoteMantadMigrationSnapshotChunk(
  pairingCode: string,
  request: MantadMigrationSnapshotChunkRequest,
  options: CatalogRequestOptions = {}
): Promise<MantadMigrationSnapshotChunkResult> {
  const pairing = parsePairingCode(pairingCode)
  if (!pairing) {
    throw new Error('mantad_migration_pairing_code_invalid')
  }
  const response = await sendSupportedMigrationRequest(
    pairing,
    'mantad.migration.stageSnapshotChunk',
    request,
    options
  )
  if (!response.ok) {
    throw new Error(`mantad_migration_snapshot_failed:${response.error.message}`)
  }
  return parseMantadMigrationSnapshotChunkResult(response.result, request)
}

export async function stageRemoteMantadMigrationBlobChunk(
  pairingCode: string,
  request: MantadMigrationBlobChunkRequest,
  options: CatalogRequestOptions = {}
): Promise<MantadMigrationBlobChunkResult> {
  const pairing = parsePairingCode(pairingCode)
  if (!pairing) {
    throw new Error('mantad_migration_pairing_code_invalid')
  }
  const response = await sendSupportedMigrationRequest(
    pairing,
    'mantad.migration.stageBlobChunk',
    request,
    options,
    false,
    null,
    // Recheck every request so a downgraded destination cannot stage an unsupported blob kind.
    (capabilities) => {
      const unsupported = findUnsupportedMigrationBlobKind([request.blob], capabilities)
      if (unsupported) {
        throw new Error(mantadMigrationBlobKindUnsupportedBlocker(unsupported))
      }
    }
  )
  if (!response.ok) {
    throw new Error(`mantad_migration_blob_failed:${response.error.message}`)
  }
  return parseMantadMigrationBlobChunkResult(response.result, request)
}
