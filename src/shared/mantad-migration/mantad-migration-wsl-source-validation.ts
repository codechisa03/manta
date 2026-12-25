import type {
  MantadMigrationLocalWslManifestSource,
  MantadMigrationManifest
} from './mantad-migration-manifest'
import {
  MAX_MANTAD_MIGRATION_FOLDER_WORKSPACES,
  MAX_MANTAD_MIGRATION_REPOSITORIES,
  boundedStringArray,
  requiredString
} from './mantad-migration-manifest-fields'
import { isMantadMigrationLocalWslSource } from './mantad-migration-source-kind'

function scopeIds(value: unknown, maximum: number, invalid: string): string[] {
  if (Array.isArray(value) && value.length > maximum) {
    throw new Error('mantad_migration_manifest_source_too_many')
  }
  return boundedStringArray(value, maximum, invalid)
}

export function parseLocalWslSource(
  value: Record<string, unknown>
): MantadMigrationLocalWslManifestSource {
  // A non-SSH source naming an SSH target could only be a confused or forged manifest.
  if (value.sshTargetId !== undefined) {
    throw new Error('mantad_migration_manifest_source_invalid')
  }
  const generation = value.generation
  if (!Number.isSafeInteger(generation) || Number(generation) < 1) {
    throw new Error('mantad_migration_manifest_source_generation_invalid')
  }
  return {
    kind: 'local-wsl',
    distro: requiredString(value.distro, 'source.distro'),
    ...(value.distroGuid === undefined
      ? {}
      : { distroGuid: requiredString(value.distroGuid, 'source.distroGuid') }),
    scopeRepoIds: scopeIds(
      value.scopeRepoIds,
      MAX_MANTAD_MIGRATION_REPOSITORIES,
      'source.scopeRepoIds_invalid'
    ),
    scopeFolderWorkspaceIds: scopeIds(
      value.scopeFolderWorkspaceIds,
      MAX_MANTAD_MIGRATION_FOLDER_WORKSPACES,
      'source.scopeFolderWorkspaceIds_invalid'
    ),
    generation: Number(generation)
  }
}

/** The catalog a WSL source moves is exactly its declared scope; the host never infers scope. */
export function assertLocalWslScopeMatchesPayload(manifest: MantadMigrationManifest): void {
  const { source, payload } = manifest
  if (!isMantadMigrationLocalWslSource(source)) {
    return
  }
  const sameIds = (declared: readonly string[], rows: readonly { id: string }[]): boolean => {
    const ids = new Set(rows.map((row) => row.id))
    // A doubled declared id would let one payload row through unscoped.
    return (
      new Set(declared).size === declared.length &&
      declared.length === ids.size &&
      declared.every((id) => ids.has(id))
    )
  }
  if (
    !sameIds(source.scopeRepoIds, payload.repositories) ||
    !sameIds(source.scopeFolderWorkspaceIds, payload.folderWorkspaces)
  ) {
    throw new Error('mantad_migration_manifest_source_scope_mismatch')
  }
}
