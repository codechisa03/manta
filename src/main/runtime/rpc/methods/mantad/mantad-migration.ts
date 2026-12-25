import type { z } from 'zod'
import {
  MantadMigrationCatalogParams,
  MantadMigrationCatalogReferenceParams,
  MantadMigrationCommitCatalogParams
} from '../../../../../shared/rpc-contract/host-management/mantad-migration-params'
import { parseMantadMigrationManifest } from '../../../../../shared/mantad-migration/mantad-migration-manifest-validation'
import { MantadMigrationSnapshotChunkRequestSchema } from '../../../../../shared/mantad-migration/mantad-migration-scrollback'
import { MantadMigrationBlobChunkRequestSchema } from '../../../../../shared/mantad-migration/mantad-migration-blob-transfer'
import { assertMantadMigrationManifestDigest } from '../../../../mantad/migration/mantad-migration-manifest-digest'
import { assertMantadMigrationSourceServedHere } from '../../../../mantad/migration/mantad-migration-wsl-destination'
import { defineMethod, type RpcContext } from '../../core'

export const MANTAD_MIGRATION_METHODS = [
  defineMethod({
    name: 'mantad.migration.stageCatalog',
    permission: 'host-admin',
    share: 'not-shared',
    params: MantadMigrationCatalogParams,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.mantadMigration.stageCatalog(migrationManifest(params), {
        signal: context.signal
      })
    }
  }),
  defineMethod({
    name: 'mantad.migration.commitCatalog',
    permission: 'host-admin',
    share: 'not-shared',
    params: MantadMigrationCommitCatalogParams,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.mantadMigration.commitCatalog(migrationManifest(params), {
        signal: context.signal,
        ...(params.expectedBlobs ? { expectedBlobs: params.expectedBlobs } : {})
      })
    }
  }),
  defineMethod({
    name: 'mantad.migration.stageSnapshotChunk',
    permission: 'host-admin',
    share: 'not-shared',
    params: MantadMigrationSnapshotChunkRequestSchema,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.mantadMigration.stageSnapshotChunk(params)
    }
  }),
  // A separate method, not a field on stageSnapshotChunk: an older host would strip the field and
  // stage the bytes as a snapshot.
  defineMethod({
    name: 'mantad.migration.stageBlobChunk',
    permission: 'host-admin',
    share: 'not-shared',
    params: MantadMigrationBlobChunkRequestSchema,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.mantadMigration.stageBlobChunk(params)
    }
  }),
  defineMethod({
    name: 'mantad.migration.abortCatalog',
    permission: 'host-admin',
    share: 'not-shared',
    params: MantadMigrationCatalogParams,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.mantadMigration.abortCatalog(migrationManifest(params), {
        signal: context.signal
      })
    }
  }),
  // Why a reference: a source fenced on a manifest no request can carry must still be releasable.
  defineMethod({
    name: 'mantad.migration.abortCatalogByReference',
    permission: 'host-admin',
    share: 'not-shared',
    params: MantadMigrationCatalogReferenceParams,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.mantadMigration.abortCatalogByReference(params, {
        signal: context.signal
      })
    }
  }),
  defineMethod({
    name: 'mantad.migration.catalogState',
    permission: 'host-admin',
    share: 'not-shared',
    params: MantadMigrationCatalogParams,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.mantadMigration.getCatalogState(migrationManifest(params))
    }
  })
]

function migrationManifest(params: z.infer<typeof MantadMigrationCatalogParams>) {
  const manifest = parseMantadMigrationManifest(params.manifest)
  // Raw, not parsed: parsing drops fields this host predates, which a newer client signed.
  assertMantadMigrationManifestDigest(params.manifest)
  assertMantadMigrationSourceServedHere(manifest.source)
  return manifest
}

function requireMigrationRuntimeClient(context: RpcContext): void {
  if (context.clientKind !== 'runtime' || !context.pairedDeviceId) {
    throw new Error('mantad_migration_runtime_client_required')
  }
}
