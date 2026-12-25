import { parseMantadMigrationCatalogReferenceAbortResult } from '../../../../shared/mantad-migration/mantad-migration-catalog-state'
import type {
  MantadMigrationCatalogReference,
  MantadMigrationCatalogReferenceAbortResult
} from '../../../../shared/mantad-migration/mantad-migration-manifest'
import { MANTAD_MIGRATION_CATALOG_ABORT_BY_REFERENCE_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/mantad-runtime-capabilities'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  MANTAD_MIGRATION_DESTINATION_UNSUPPORTED,
  sendSupportedMigrationRequest,
  type CatalogRequestOptions
} from './mantad-migration-request'

/** Unlike migration-unsupported, this refusal cannot prove no earlier stage exists. */
export const MANTAD_MIGRATION_DESTINATION_ABORT_BY_REFERENCE_UNSUPPORTED =
  'mantad_migration_destination_abort_by_reference_unsupported:Update Manta on this host to cancel this move.'

/** Abort by manifest identity when the full request cannot fit the sealed frame. */
export async function abortRemoteMantadMigrationCatalogByReference(
  pairingCode: string,
  manifest: MantadMigrationCatalogReference,
  options: CatalogRequestOptions = {}
): Promise<MantadMigrationCatalogReferenceAbortResult> {
  const pairing = parsePairingCode(pairingCode)
  if (!pairing) {
    throw new Error('mantad_migration_pairing_code_invalid')
  }
  let supportsReference = false
  let response: RuntimeRpcResponse<unknown>
  try {
    response = await sendSupportedMigrationRequest(
      pairing,
      'mantad.migration.abortCatalogByReference',
      { migrationId: manifest.migrationId, manifestSha256: manifest.manifestSha256 },
      options,
      false,
      null,
      (capabilities) => {
        supportsReference = capabilities.includes(
          MANTAD_MIGRATION_CATALOG_ABORT_BY_REFERENCE_RUNTIME_CAPABILITY
        )
        if (!supportsReference) {
          throw new Error(MANTAD_MIGRATION_DESTINATION_ABORT_BY_REFERENCE_UNSUPPORTED)
        }
      }
    )
  } catch (error) {
    // A missing method on a host that advertised it proves nothing about what it staged.
    if (
      supportsReference &&
      error instanceof Error &&
      error.message === MANTAD_MIGRATION_DESTINATION_UNSUPPORTED
    ) {
      throw new Error(MANTAD_MIGRATION_DESTINATION_ABORT_BY_REFERENCE_UNSUPPORTED)
    }
    throw error
  }
  if (!response.ok) {
    throw new Error(`mantad_migration_abort_failed:${response.error.message}`)
  }
  return parseMantadMigrationCatalogReferenceAbortResult(response.result, manifest)
}
