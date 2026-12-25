/** Expose fenced-source checks/release through the cutover port; conversion owns terminal assessment, export and fence acquisition. */
import type { MantadMigrationSourceKind } from '../../../../shared/mantad-migration/mantad-migration-source-kind'
import type {
  MantadMigrationCatalogPayload,
  MantadMigrationManifest
} from '../../../../shared/mantad-migration/mantad-migration-manifest'
import type { MantadMigrationSourceCutover } from '../../../../shared/mantad-migration/mantad-migration-source-cutover'
import type {
  MantadMigrationExportedBlob,
  MantadMigrationManifestExportOptions
} from '../../../persistence/migrating-mantad-catalog/source/catalog/mantad-migration-manifest-export'
import type {
  MantadMigrationFenceResult,
  MantadMigrationFenceState
} from '../../../ssh/migration-source/mantad-migration-source-fence'
import type { MantadMigrationTerminalVerdict } from '../../../ssh/migration-source/mantad-migration-terminal-gate'

export type MantadMigrationSourceCutoverPort = {
  /** Before every stage and commit; throws unless the fenced source still matches the journal.
   * Returns the bytes of the blobs its manifest names, which that match proves are the journaled ones. */
  verifyFence: (cutover: MantadMigrationSourceCutover) => MantadMigrationExportedBlob[]
  /** Drops the fence, then the journal; only on proof the destination holds nothing. */
  releaseFence: (cutover: MantadMigrationSourceCutover) => Promise<void>
}

type MantadMigrationFenceAcquireArgs = {
  destinationEnvironmentId: string
  destinationName: string
  terminalProof: MantadMigrationTerminalVerdict
  now?: () => Date
  signal?: AbortSignal
}

export type MantadMigrationSource = MantadMigrationSourceCutoverPort & {
  readonly kind: MantadMigrationSourceKind
  readonly journalKey: string
  collectCatalog: () => MantadMigrationCatalogPayload
  /** Rewrite paths before signing; export must not mutate source. */
  exportManifest: (options?: MantadMigrationManifestExportOptions) => MantadMigrationManifest
  /** Before the fence. Loss of contact is `unverifiable`, never `exited`. */
  assessTerminals: () => Promise<MantadMigrationTerminalVerdict>
  retireProvenExitedTerminals: (proof: MantadMigrationTerminalVerdict) => void
  /** Throws when the journal cannot be read: an unreadable record keeps the source fenced. */
  resolveFence: () => MantadMigrationFenceState
  /** Journal, then fence, then flush, then the terminal re-check under the fence. */
  acquireFence: (args: MantadMigrationFenceAcquireArgs) => Promise<MantadMigrationFenceResult>
}
