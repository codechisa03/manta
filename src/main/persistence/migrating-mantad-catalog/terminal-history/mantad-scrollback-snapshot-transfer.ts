import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { MantadMigrationManifest } from '../../../../shared/mantad-migration/mantad-migration-manifest'
import {
  decodeMantadMigrationSnapshotChunk,
  type MantadMigrationSnapshotChunkRequest,
  type MantadMigrationSnapshotChunkResult,
  type MantadMigrationSnapshotUploadState,
  type MantadMigrationTerminalScrollbackSnapshot
} from '../../../../shared/mantad-migration/mantad-migration-scrollback'
import { syncDirectoryDurablySync } from '../../../filesystem/durable-file-write'
import {
  getTerminalScrollbackSnapshotPath,
  getTerminalScrollbackSnapshotRoot,
  type TerminalScrollbackSnapshotStorage
} from '../../../pty/scrollback/terminal-scrollback-snapshots'
import {
  appendMantadMigrationStagedChunk,
  ensureMantadMigrationDirectory,
  inspectMantadMigrationFinalFile,
  linkMantadMigrationStagedFile,
  mantadMigrationFileMatches,
  mantadMigrationStagedFileSize,
  mantadMigrationStagingDirectory,
  pruneMantadMigrationStagingDirectories,
  removeMantadMigrationStagingDirectory,
  requireStagedMantadMigrationManifest
} from '../blob-transfer/mantad-migration-staged-file'

/** Only the staged manifest's snapshots may receive chunks; retried ranges must match. */
export function stageMantadMigrationSnapshotChunk(args: {
  stagedManifest: MantadMigrationManifest | null
  storage: TerminalScrollbackSnapshotStorage
  request: MantadMigrationSnapshotChunkRequest
}): MantadMigrationSnapshotChunkResult {
  const manifest = requireStagedMantadMigrationManifest(
    args.stagedManifest,
    args.request,
    'mantad_migration_snapshot_catalog_not_staged'
  )
  const descriptor = requireDescriptor(manifest, args.request.ref)
  const bytes = decodeMantadMigrationSnapshotChunk(args.request.bytesBase64)
  ensureMantadMigrationDirectory(stagingDirectory(args.storage, manifest))
  const acknowledgedOffset = appendMantadMigrationStagedChunk({
    channel: 'snapshot',
    path: stagedSnapshotPath(args.storage, manifest, descriptor),
    offset: args.request.offset,
    bytes,
    byteLength: descriptor.byteLength
  })
  return {
    migrationId: args.request.migrationId,
    manifestSha256: args.request.manifestSha256,
    ref: args.request.ref,
    acknowledgedOffset
  }
}

export function inspectMantadMigrationSnapshotUploads(
  manifest: MantadMigrationManifest,
  storage: TerminalScrollbackSnapshotStorage
): MantadMigrationSnapshotUploadState[] | undefined {
  const snapshots = manifest.payload.dormantState?.terminalScrollbackSnapshots ?? []
  if (snapshots.length === 0) {
    return undefined
  }
  return snapshots.map((descriptor) => ({
    ...descriptor,
    receivedBytes:
      inspectFinalSnapshot(storage, descriptor) === 'matching'
        ? descriptor.byteLength
        : mantadMigrationStagedFileSize(
            stagedSnapshotPath(storage, manifest, descriptor),
            descriptor.byteLength
          )
  }))
}

export function assertMantadMigrationSnapshotsReady(
  manifest: MantadMigrationManifest,
  storage: TerminalScrollbackSnapshotStorage
): void {
  for (const upload of inspectMantadMigrationSnapshotUploads(manifest, storage) ?? []) {
    const finalStatus = inspectFinalSnapshot(storage, upload)
    if (finalStatus === 'conflict') {
      throw new Error(`mantad_migration_snapshot_destination_conflict:${upload.ref}`)
    }
    if (upload.receivedBytes !== upload.byteLength) {
      throw new Error(`mantad_migration_snapshot_incomplete:${upload.ref}`)
    }
    const path =
      finalStatus === 'matching'
        ? getTerminalScrollbackSnapshotPath(upload.ref, storage)
        : stagedSnapshotPath(storage, manifest, upload)
    if (!path || !mantadMigrationFileMatches(path, upload)) {
      throw new Error(`mantad_migration_snapshot_digest_mismatch:${upload.ref}`)
    }
  }
}

export function commitMantadMigrationSnapshots(
  manifest: MantadMigrationManifest,
  storage: TerminalScrollbackSnapshotStorage
): void {
  const snapshots = manifest.payload.dormantState?.terminalScrollbackSnapshots ?? []
  assertMantadMigrationSnapshotsReady(manifest, storage)
  const root = getTerminalScrollbackSnapshotRoot(storage)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  for (const descriptor of snapshots) {
    const finalPath = getTerminalScrollbackSnapshotPath(descriptor.ref, storage)
    if (!finalPath) {
      throw new Error('mantad_migration_snapshot_ref_invalid')
    }
    linkMantadMigrationStagedFile({
      stagedPath: stagedSnapshotPath(storage, manifest, descriptor),
      finalPath,
      expected: descriptor,
      conflictError: `mantad_migration_snapshot_destination_conflict:${descriptor.ref}`
    })
  }
  syncDirectoryDurablySync(root)
  removeMantadMigrationStagingDirectory(root, manifest)
}

export function abortMantadMigrationSnapshots(
  manifest: MantadMigrationManifest,
  storage: TerminalScrollbackSnapshotStorage
): void {
  removeMantadMigrationStagingDirectory(getTerminalScrollbackSnapshotRoot(storage), manifest)
}

export function pruneMantadMigrationSnapshotStaging(
  stagedManifests: readonly MantadMigrationManifest[],
  storage: TerminalScrollbackSnapshotStorage
): void {
  pruneMantadMigrationStagingDirectories(getTerminalScrollbackSnapshotRoot(storage), stagedManifests)
}

function requireDescriptor(
  manifest: MantadMigrationManifest,
  ref: string
): MantadMigrationTerminalScrollbackSnapshot {
  const descriptor = manifest.payload.dormantState?.terminalScrollbackSnapshots?.find(
    (entry) => entry.ref === ref
  )
  if (!descriptor) {
    throw new Error('mantad_migration_snapshot_unknown')
  }
  return descriptor
}

function inspectFinalSnapshot(
  storage: TerminalScrollbackSnapshotStorage,
  descriptor: MantadMigrationTerminalScrollbackSnapshot
): 'absent' | 'matching' | 'conflict' {
  return inspectMantadMigrationFinalFile(
    getTerminalScrollbackSnapshotPath(descriptor.ref, storage),
    descriptor
  )
}

function stagingDirectory(
  storage: TerminalScrollbackSnapshotStorage,
  manifest: MantadMigrationManifest
): string {
  return mantadMigrationStagingDirectory(getTerminalScrollbackSnapshotRoot(storage), manifest)
}

function stagedSnapshotPath(
  storage: TerminalScrollbackSnapshotStorage,
  manifest: MantadMigrationManifest,
  descriptor: MantadMigrationTerminalScrollbackSnapshot
): string {
  return join(stagingDirectory(storage, manifest), `${descriptor.ref}.${descriptor.sha256}.part`)
}
