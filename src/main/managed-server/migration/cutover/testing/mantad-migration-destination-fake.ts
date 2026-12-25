import { vi, type Mock } from 'vitest'
import type {
  MantadMigrationCatalogState,
  MantadMigrationManifest
} from '../../../../../shared/mantad-migration/mantad-migration-manifest'
import { parseMantadMigrationManifest } from '../../../../../shared/mantad-migration/mantad-migration-manifest-validation'
import { advertisedMantadMigrationDestinationCapabilities } from '../../../../mantad/migration/mantad-migration-destination-capabilities'
import { assertMantadMigrationManifestDigest } from '../../../../mantad/migration/mantad-migration-manifest-digest'
import type { Store } from '../../../../persistence/loading-store/store'
import type { MantadMigrationDestinationCatalog } from '../mantad-migration-cutover-coordinator'

type Catalog = MantadMigrationDestinationCatalog

export type FakeMantadMigrationDestination = { commits: number } & {
  [Method in keyof Catalog]: Mock<Catalog[Method]>
}

/** Model idempotent stage and receipt-keyed commit with separate catalog state for each migration, including later deltas. */
export function fakeMantadMigrationDestination(): FakeMantadMigrationDestination {
  const states = new Map<string, 'absent' | 'staged' | 'committed'>()
  const stateOf = (manifest: Pick<MantadMigrationManifest, 'migrationId'>) =>
    states.get(manifest.migrationId) ?? 'absent'
  const view = (manifest: MantadMigrationManifest): MantadMigrationCatalogState => {
    const state = stateOf(manifest)
    const base = { migrationId: manifest.migrationId, manifestSha256: manifest.manifestSha256 }
    if (state === 'committed') {
      return {
        ...base,
        state,
        receipt: {
          version: 1,
          migrationId: manifest.migrationId,
          manifestSha256: manifest.manifestSha256,
          source: manifest.source,
          importedAt: '2026-10-01T00:00:00.000Z',
          repositoryIds: [],
          projectGroupIds: [],
          folderWorkspaceIds: []
        }
      }
    }
    return state === 'staged'
      ? { ...base, state, stagedAt: '2026-10-01T00:00:00.000Z', snapshotUploads: [] }
      : { ...base, state }
  }
  const destination: FakeMantadMigrationDestination = {
    commits: 0,
    readState: vi.fn<Catalog['readState']>(async (manifest: MantadMigrationManifest) =>
      view(manifest)
    ),
    stage: vi.fn<Catalog['stage']>(async (manifest: MantadMigrationManifest) => {
      if (stateOf(manifest) === 'absent') {
        states.set(manifest.migrationId, 'staged')
      }
      return view(manifest)
    }),
    commit: vi.fn<Catalog['commit']>(async (manifest: MantadMigrationManifest) => {
      if (stateOf(manifest) === 'staged') {
        states.set(manifest.migrationId, 'committed')
        destination.commits += 1
      }
      return view(manifest)
    }),
    abort: vi.fn<Catalog['abort']>(async (manifest: MantadMigrationManifest) => {
      const aborted = stateOf(manifest) === 'staged'
      if (aborted) {
        states.set(manifest.migrationId, 'absent')
      }
      return { ...view(manifest), aborted, ...(aborted ? {} : { durableAbsent: true as const }) }
    }),
    abortByReference: vi.fn<Catalog['abortByReference']>(async (manifest) => {
      const identity = {
        migrationId: manifest.migrationId,
        manifestSha256: manifest.manifestSha256
      }
      if (stateOf(manifest) === 'committed') {
        return { ...identity, state: 'committed', aborted: false }
      }
      const aborted = stateOf(manifest) === 'staged'
      states.delete(manifest.migrationId)
      return { ...identity, state: 'absent', aborted, durableAbsent: true }
    }),
    stageChunk: vi.fn<Catalog['stageChunk']>(),
    readCapabilities: vi.fn<Catalog['readCapabilities']>(async () => []),
    stageBlobChunk: vi.fn<Catalog['stageBlobChunk']>()
  }
  return destination
}

/** A host server's real import, behind manifests sent as the RPC handler receives them. */
export function storeBackedMantadMigrationDestination(server: Store): Catalog {
  const sent = (manifest: MantadMigrationManifest): MantadMigrationManifest => {
    const raw = JSON.parse(JSON.stringify(manifest))
    assertMantadMigrationManifestDigest(raw)
    return parseMantadMigrationManifest(raw)
  }
  return {
    readState: async (manifest) => server.getMantadMigrationCatalogState(sent(manifest)),
    stage: async (manifest) => server.stageMantadMigrationCatalog(sent(manifest)),
    commit: async (manifest) => server.commitStagedMantadMigrationCatalog(sent(manifest)),
    abort: async (manifest) => {
      const result = server.abortStagedMantadMigrationCatalog(sent(manifest))
      return result.aborted ? result : { ...result, durableAbsent: true as const }
    },
    abortByReference: async (reference) =>
      server.abortStagedMantadMigrationCatalogByReference(reference),
    stageChunk: async (request) => server.stageMantadMigrationSnapshotChunk(request),
    readCapabilities: async () => advertisedMantadMigrationDestinationCapabilities(),
    stageBlobChunk: async (request) => server.stageMantadMigrationBlobChunk(request)
  }
}
