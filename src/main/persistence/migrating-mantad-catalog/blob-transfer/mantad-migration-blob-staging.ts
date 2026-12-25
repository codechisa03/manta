// The manifest omits blobs; descriptor filenames make staged uploads resumable after restart.
import { readFileSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  MANTAD_MIGRATION_BLOB_KINDS,
  assertMantadMigrationBlobSet,
  decodeMantadMigrationBlobChunk,
  mantadMigrationBlobIdentity,
  parseMantadMigrationBlobDescriptor,
  sameMantadMigrationBlob,
  type MantadMigrationBlobChunkRequest,
  type MantadMigrationBlobChunkResult,
  type MantadMigrationBlobDescriptor,
  type MantadMigrationBlobKind,
  type MantadMigrationBlobUploadState
} from '../../../../shared/mantad-migration/mantad-migration-blob-transfer'
import type { MantadMigrationManifest } from '../../../../shared/mantad-migration/mantad-migration-manifest'
import { syncDirectoryDurablySync } from '../../../filesystem/durable-file-write'
import {
  appendMantadMigrationStagedChunk,
  ensureMantadMigrationDirectory,
  inspectMantadMigrationFinalFile,
  linkMantadMigrationStagedFile,
  mantadMigrationFileMatches,
  mantadMigrationStagedFileSize,
  mantadMigrationStagingDirectory,
  mantadMigrationStagingKey,
  pruneMantadMigrationKeyedDirectories,
  pruneMantadMigrationStagingDirectories,
  removeMantadMigrationStagingDirectory,
  requireStagedMantadMigrationManifest,
  type MantadMigrationRequestIdentity
} from './mantad-migration-staged-file'

const RECEIVED_DIRECTORY = 'received'
const STAGED_BLOB_NAME = /^([^.]+)\.([a-f0-9]{64})\.([1-9][0-9]*)\.part$/

type MantadMigrationBlobName = Pick<MantadMigrationBlobDescriptor, 'blobKind' | 'key'>

type ReceivedBlobPathResolver = (
  root: string,
  manifest: MantadMigrationRequestIdentity,
  descriptor: MantadMigrationBlobName
) => string

const receivedDirectoryPath: ReceivedBlobPathResolver = (root, manifest, descriptor) =>
  join(receivedBlobsDirectory(root, manifest), descriptor.blobKind, descriptor.key)

const RECEIVED_BLOB_DESTINATIONS: Record<MantadMigrationBlobKind, ReceivedBlobPathResolver> = {
  'terminal-restore-hints': receivedDirectoryPath,
  'shell-history': receivedDirectoryPath,
  'agent-session-records': receivedDirectoryPath,
  'terminal-history': receivedDirectoryPath,
  'automation-run-history': receivedDirectoryPath
}

export function getMantadMigrationReceivedBlobPath(
  root: string,
  manifest: MantadMigrationRequestIdentity,
  descriptor: MantadMigrationBlobName
): string {
  return RECEIVED_BLOB_DESTINATIONS[descriptor.blobKind](root, manifest, descriptor)
}

export function listMantadMigrationReceivedBlobNames(
  root: string,
  manifest: MantadMigrationRequestIdentity,
  blobKind: MantadMigrationBlobKind
): string[] {
  return readDirectory(join(receivedBlobsDirectory(root, manifest), blobKind))
}

export type MantadMigrationBlobChunkStaging = {
  stagedManifest: MantadMigrationManifest | null
  root: string
  request: MantadMigrationBlobChunkRequest
}

export function stageMantadMigrationBlobChunk(
  args: MantadMigrationBlobChunkStaging
): MantadMigrationBlobChunkResult {
  const manifest = requireStagedMantadMigrationManifest(
    args.stagedManifest,
    args.request,
    'mantad_migration_blob_catalog_not_staged'
  )
  const descriptor = parseMantadMigrationBlobDescriptor(args.request.blob)
  const bytes = decodeMantadMigrationBlobChunk(args.request.bytesBase64)
  const staged = stagedBlobDescriptors(args.root, manifest)
  const existing = staged.find(
    (entry) => mantadMigrationBlobIdentity(entry) === mantadMigrationBlobIdentity(descriptor)
  )
  if (existing && !sameMantadMigrationBlob(existing, descriptor)) {
    // Replacing staged bytes requires abort and restage.
    throw new Error(`mantad_migration_blob_descriptor_conflict:${descriptor.blobKind}`)
  }
  if (!existing) {
    assertMantadMigrationBlobSet([...staged, descriptor])
  }
  const path = stagedBlobPath(args.root, manifest, descriptor)
  ensureMantadMigrationDirectory(dirname(path))
  const receivedBytes = appendMantadMigrationStagedChunk({
    channel: 'blob',
    path,
    offset: args.request.offset,
    bytes,
    byteLength: descriptor.byteLength
  })
  return {
    migrationId: args.request.migrationId,
    manifestSha256: args.request.manifestSha256,
    blobKind: descriptor.blobKind,
    key: descriptor.key,
    receivedBytes
  }
}

export function inspectMantadMigrationBlobUploads(
  manifest: MantadMigrationManifest,
  root: string
): MantadMigrationBlobUploadState[] | undefined {
  const uploads = stagedBlobDescriptors(root, manifest).map((descriptor) => ({
    ...descriptor,
    receivedBytes:
      inspectReceivedBlob(root, manifest, descriptor) === 'matching'
        ? descriptor.byteLength
        : mantadMigrationStagedFileSize(
            stagedBlobPath(root, manifest, descriptor),
            descriptor.byteLength
          )
  }))
  return uploads.length > 0 ? uploads : undefined
}

export function assertMantadMigrationBlobsReady(
  manifest: MantadMigrationManifest,
  root: string
): void {
  for (const upload of inspectMantadMigrationBlobUploads(manifest, root) ?? []) {
    const label = `${upload.blobKind}:${upload.key}`
    const finalStatus = inspectReceivedBlob(root, manifest, upload)
    if (finalStatus === 'conflict') {
      throw new Error(`mantad_migration_blob_destination_conflict:${label}`)
    }
    if (upload.receivedBytes !== upload.byteLength) {
      throw new Error(`mantad_migration_blob_incomplete:${label}`)
    }
    if (
      finalStatus !== 'matching' &&
      !mantadMigrationFileMatches(stagedBlobPath(root, manifest, upload), upload)
    ) {
      throw new Error(`mantad_migration_blob_digest_mismatch:${label}`)
    }
  }
}

/** Verified staged files; call after assertMantadMigrationBlobsReady in the same synchronous turn. */
export function stagedMantadMigrationBlobFiles(
  manifest: MantadMigrationManifest,
  root: string
): { descriptor: MantadMigrationBlobDescriptor; path: string }[] {
  return stagedBlobDescriptors(root, manifest).map((descriptor) => ({
    descriptor,
    path: stagedBlobPath(root, manifest, descriptor)
  }))
}

/** A blob's verified bytes, staged or already moved to received by an earlier commit attempt. */
export function readMantadMigrationBlob(
  manifest: MantadMigrationManifest,
  root: string,
  descriptor: MantadMigrationBlobDescriptor
): Buffer {
  for (const path of [
    stagedBlobPath(root, manifest, descriptor),
    getMantadMigrationReceivedBlobPath(root, manifest, descriptor)
  ]) {
    if (mantadMigrationFileMatches(path, descriptor)) {
      return readFileSync(path)
    }
  }
  throw new Error(`mantad_migration_blob_incomplete:${descriptor.blobKind}:${descriptor.key}`)
}

/** Reject missing or extra blobs, including leftovers from another capture. */
export function assertMantadMigrationBlobSetMatches(
  manifest: MantadMigrationManifest,
  root: string,
  expected: readonly MantadMigrationBlobDescriptor[]
): void {
  assertMantadMigrationBlobSet(expected)
  const wanted = new Map(expected.map((entry) => [mantadMigrationBlobIdentity(entry), entry]))
  const staged = stagedBlobDescriptors(root, manifest)
  const stagedIds = new Set(staged.map(mantadMigrationBlobIdentity))
  for (const descriptor of staged) {
    const match = wanted.get(mantadMigrationBlobIdentity(descriptor))
    if (!match || !sameMantadMigrationBlob(match, descriptor)) {
      throw blobSetMismatch(descriptor)
    }
  }
  for (const identity of receivedBlobIdentities(root, manifest)) {
    if (!wanted.has(identity)) {
      throw new Error('mantad_migration_blob_set_mismatch')
    }
  }
  for (const descriptor of expected) {
    // Previous commit attempts may have moved these bytes to received.
    if (
      !stagedIds.has(mantadMigrationBlobIdentity(descriptor)) &&
      inspectReceivedBlob(root, manifest, descriptor) !== 'matching'
    ) {
      throw blobSetMismatch(descriptor)
    }
  }
}

/** Call assertMantadMigrationBlobsReady in the same synchronous turn so no chunk can change verified bytes. */
export function commitMantadMigrationBlobs(manifest: MantadMigrationManifest, root: string): void {
  const directories = new Set<string>()
  for (const descriptor of stagedBlobDescriptors(root, manifest)) {
    const finalPath = getMantadMigrationReceivedBlobPath(root, manifest, descriptor)
    ensureMantadMigrationDirectory(dirname(finalPath))
    linkMantadMigrationStagedFile({
      stagedPath: stagedBlobPath(root, manifest, descriptor),
      finalPath,
      expected: descriptor,
      conflictError: `mantad_migration_blob_destination_conflict:${descriptor.blobKind}:${descriptor.key}`
    })
    directories.add(dirname(finalPath))
  }
  for (const directory of directories) {
    syncDirectoryDurablySync(directory)
  }
  removeMantadMigrationStagingDirectory(root, manifest)
}

/** Also remove blobs moved by a commit that never landed. */
export function abortMantadMigrationBlobs(manifest: MantadMigrationManifest, root: string): void {
  removeMantadMigrationStagingDirectory(root, manifest)
  rmSync(receivedBlobsDirectory(root, manifest), { recursive: true, force: true })
}

export function pruneMantadMigrationBlobStaging(
  stagedManifests: readonly MantadMigrationManifest[],
  committedMigrations: readonly MantadMigrationRequestIdentity[],
  root: string
): void {
  pruneMantadMigrationStagingDirectories(root, stagedManifests)
  pruneMantadMigrationKeyedDirectories(join(root, RECEIVED_DIRECTORY), [
    ...stagedManifests,
    ...committedMigrations
  ])
}

function blobSetMismatch(descriptor: MantadMigrationBlobDescriptor): Error {
  return new Error(`mantad_migration_blob_set_mismatch:${descriptor.blobKind}:${descriptor.key}`)
}

function receivedBlobIdentities(root: string, manifest: MantadMigrationManifest): string[] {
  const received = receivedBlobsDirectory(root, manifest)
  return MANTAD_MIGRATION_BLOB_KINDS.flatMap((blobKind) =>
    readDirectory(join(received, blobKind)).map((key) =>
      mantadMigrationBlobIdentity({ blobKind, key })
    )
  )
}

function stagedBlobDescriptors(
  root: string,
  manifest: MantadMigrationManifest
): MantadMigrationBlobDescriptor[] {
  const staging = mantadMigrationStagingDirectory(root, manifest)
  const descriptors: MantadMigrationBlobDescriptor[] = []
  for (const blobKind of MANTAD_MIGRATION_BLOB_KINDS) {
    for (const name of readDirectory(join(staging, blobKind))) {
      const match = STAGED_BLOB_NAME.exec(name)
      if (!match) {
        continue
      }
      try {
        descriptors.push(
          parseMantadMigrationBlobDescriptor({
            blobKind,
            key: match[1],
            sha256: match[2],
            byteLength: Number(match[3])
          })
        )
      } catch {
        // Foreign names cannot belong to the staged set.
      }
    }
  }
  return descriptors
}

function readDirectory(path: string): string[] {
  try {
    return readdirSync(path).sort()
  } catch {
    return []
  }
}

function inspectReceivedBlob(
  root: string,
  manifest: MantadMigrationManifest,
  descriptor: MantadMigrationBlobDescriptor
): 'absent' | 'matching' | 'conflict' {
  return inspectMantadMigrationFinalFile(
    getMantadMigrationReceivedBlobPath(root, manifest, descriptor),
    descriptor
  )
}

function receivedBlobsDirectory(root: string, manifest: MantadMigrationRequestIdentity): string {
  return join(root, RECEIVED_DIRECTORY, mantadMigrationStagingKey(manifest))
}

function stagedBlobPath(
  root: string,
  manifest: MantadMigrationManifest,
  descriptor: MantadMigrationBlobDescriptor
): string {
  return join(
    mantadMigrationStagingDirectory(root, manifest),
    descriptor.blobKind,
    `${descriptor.key}.${descriptor.sha256}.${descriptor.byteLength}.part`
  )
}
