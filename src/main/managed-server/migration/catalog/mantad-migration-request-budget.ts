import type { MantadMigrationManifest } from '../../../../shared/mantad-migration/mantad-migration-manifest'
import {
  REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES,
  REMOTE_RUNTIME_REQUEST_ENVELOPE_RESERVE_BYTES
} from '../../../../shared/remote-runtime/remote-runtime-memory-limits'
import { describeOversizedMantadMigrationPayload } from './mantad-migration-payload-capacity'

/** The largest catalog-request params that still fit the host's sealed inbound frame. */
export const MANTAD_MIGRATION_REQUEST_PARAMS_BUDGET_BYTES =
  REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES - REMOTE_RUNTIME_REQUEST_ENVELOPE_RESERVE_BYTES

/** Reject oversized manifest requests before fencing: stage/state/full abort would all exceed the sealed frame and close its socket. */
export function assertMantadMigrationRequestFits(params: {
  manifest: MantadMigrationManifest
}): void {
  if (!mantadMigrationRequestFits(params)) {
    throw new Error(
      describeOversizedMantadMigrationPayload(
        params.manifest.payload,
        MANTAD_MIGRATION_REQUEST_PARAMS_BUDGET_BYTES
      )
    )
  }
}

export function mantadMigrationRequestFits(params: { manifest: MantadMigrationManifest }): boolean {
  return (
    Buffer.byteLength(JSON.stringify(params), 'utf8') <= MANTAD_MIGRATION_REQUEST_PARAMS_BUDGET_BYTES
  )
}
