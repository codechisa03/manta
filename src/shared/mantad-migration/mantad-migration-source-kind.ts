/** Legacy SSH omits source.kind to preserve signed bytes/digests. Other kinds must set kind and omit sshTargetId:
 * older destinations strip unknown fields, then fail parsing instead of importing a non-SSH source as SSH. */
import type {
  MantadMigrationLocalWslManifestSource,
  MantadMigrationManifestSource,
  MantadMigrationSshManifestSource
} from './mantad-migration-manifest'
import { MANTAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY } from '../remote-runtime/protocol/mantad-runtime-capabilities'

export const MANTAD_MIGRATION_SSH_RELAY_SOURCE_KIND = 'ssh-relay' as const

/** Non-SSH kinds and the destination capability that proves a destination parses each one. */
export const MANTAD_MIGRATION_SOURCE_KIND_CAPABILITIES = {
  'local-wsl': MANTAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY
} as const

export type MantadMigrationNonSshSourceKind = keyof typeof MANTAD_MIGRATION_SOURCE_KIND_CAPABILITIES
export type MantadMigrationSourceKind =
  | typeof MANTAD_MIGRATION_SSH_RELAY_SOURCE_KIND
  | MantadMigrationNonSshSourceKind

export const MANTAD_MIGRATION_SOURCE_KIND_UNKNOWN = 'mantad_migration_source_kind_unknown'

/** A host that cannot prove it serves the manifest's own distro refuses to stage it. */
export const MANTAD_MIGRATION_SOURCE_NOT_THIS_HOST = 'mantad_migration_source_not_this_host'

/** A manifest source as it travels: this build may not know every field a newer peer signed. */
export type MantadMigrationWireSource = Readonly<Record<string, unknown>>

export function mantadMigrationManifestSourceKind(
  source: MantadMigrationWireSource
): MantadMigrationSourceKind {
  if (source.kind === undefined) {
    return MANTAD_MIGRATION_SSH_RELAY_SOURCE_KIND
  }
  // An explicit 'ssh-relay' is refused too: SSH has exactly one encoding, so one digest.
  if (isNonSshSourceKind(source.kind)) {
    return source.kind
  }
  throw new Error(MANTAD_MIGRATION_SOURCE_KIND_UNKNOWN)
}

function isNonSshSourceKind(kind: unknown): kind is MantadMigrationNonSshSourceKind {
  return typeof kind === 'string' && Object.hasOwn(MANTAD_MIGRATION_SOURCE_KIND_CAPABILITIES, kind)
}

/** The capability a destination must advertise before it may see this source; null for SSH. */
export function requiredMantadMigrationSourceCapability(
  source: MantadMigrationWireSource
): string | null {
  const kind = mantadMigrationManifestSourceKind(source)
  return kind === MANTAD_MIGRATION_SSH_RELAY_SOURCE_KIND
    ? null
    : MANTAD_MIGRATION_SOURCE_KIND_CAPABILITIES[kind]
}

export function isMantadMigrationLocalWslSource(
  source: MantadMigrationManifestSource
): source is MantadMigrationLocalWslManifestSource {
  return 'kind' in source && source.kind === 'local-wsl'
}

/** For the SSH conversion's own steps: a WSL manifest reaching them is a bug, never a fallback. */
export function requireMantadMigrationSshSource(
  source: MantadMigrationManifestSource
): MantadMigrationSshManifestSource {
  if (isMantadMigrationLocalWslSource(source)) {
    throw new Error('mantad_migration_source_not_ssh')
  }
  return source
}
