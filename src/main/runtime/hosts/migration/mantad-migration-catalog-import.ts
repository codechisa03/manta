import type {
  MantadMigrationCatalogAbortResult,
  MantadMigrationCatalogReference,
  MantadMigrationCatalogReferenceAbortResult,
  MantadMigrationCatalogState,
  MantadMigrationManifest
} from '../../../../shared/mantad-migration/mantad-migration-manifest'
import type { MantadMigrationBlobDescriptor } from '../../../../shared/mantad-migration/mantad-migration-blob-transfer'
import type { Store } from '../../../persistence/loading-store/store'

/** A moved history waits while a shell runs in its worktree: that shell would overwrite it. */
type WorktreeHasLiveShells = (worktreeId: string) => boolean

type MantadMigrationCatalogFlushStore = Partial<Pick<Store, 'flushPendingOrThrowAsync'>>
type MantadMigrationCatalogStageStore = MantadMigrationCatalogFlushStore &
  Partial<Pick<Store, 'stageMantadMigrationCatalog'>>
type MantadMigrationCatalogCommitStore = MantadMigrationCatalogFlushStore &
  Partial<Pick<Store, 'commitStagedMantadMigrationCatalog' | 'installMantadMigrationReceivedBlobs'>>
type MantadMigrationCatalogAbortStore = MantadMigrationCatalogFlushStore &
  Partial<Pick<Store, 'abortStagedMantadMigrationCatalog'>>
type MantadMigrationCatalogAbortByReferenceStore = MantadMigrationCatalogFlushStore &
  Partial<Pick<Store, 'abortStagedMantadMigrationCatalogByReference'>>

export async function stageMantadMigrationCatalogDurably(args: {
  store: MantadMigrationCatalogStageStore
  manifest: MantadMigrationManifest
  signal?: AbortSignal
}): Promise<MantadMigrationCatalogState> {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  const result = args.store.stageMantadMigrationCatalog!(args.manifest)
  await flushMigrationState(args.store, args.signal)
  return result
}

export async function commitStagedMantadMigrationCatalogDurably(args: {
  store: MantadMigrationCatalogCommitStore
  manifest: MantadMigrationManifest
  signal?: AbortSignal
  expectedBlobs?: readonly MantadMigrationBlobDescriptor[]
  onDurableCommit: () => void
  worktreeHasLiveShells?: WorktreeHasLiveShells
}): Promise<MantadMigrationCatalogState> {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  const result = args.store.commitStagedMantadMigrationCatalog!(
    args.manifest,
    args.expectedBlobs ? { expectedBlobs: args.expectedBlobs } : {}
  )
  await flushMigrationState(args.store, args.signal)
  args.onDurableCommit()
  installReceivedBlobs(args.store, args.manifest, args.worktreeHasLiveShells)
  return result
}

/** After the durable commit, on its retries and state queries; the store load retries too. */
function installReceivedBlobs(
  store: Partial<Pick<Store, 'installMantadMigrationReceivedBlobs'>>,
  manifest: MantadMigrationManifest,
  worktreeHasLiveShells: WorktreeHasLiveShells | undefined
): void {
  try {
    store.installMantadMigrationReceivedBlobs?.(manifest, { worktreeHasLiveShells })
  } catch (error) {
    // The catalog is committed; a failed install keeps its blob for the next retry.
    console.error('[mantad-migration] installing received blobs failed:', error)
  }
}

export async function abortStagedMantadMigrationCatalogDurably(args: {
  store: MantadMigrationCatalogAbortStore
  manifest: MantadMigrationManifest
  signal?: AbortSignal
}): Promise<MantadMigrationCatalogAbortResult> {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  const result = args.store.abortStagedMantadMigrationCatalog!(args.manifest)
  // An already-absent retry may follow an in-memory abort whose flush failed.
  if (result.state === 'absent') {
    await flushMigrationState(args.store, args.signal)
    return { ...result, durableAbsent: true }
  }
  return result
}

export async function abortStagedMantadMigrationCatalogByReferenceDurably(args: {
  store: MantadMigrationCatalogAbortByReferenceStore
  reference: MantadMigrationCatalogReference
  signal?: AbortSignal
}): Promise<MantadMigrationCatalogReferenceAbortResult> {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  const result = args.store.abortStagedMantadMigrationCatalogByReference!(args.reference)
  await flushMigrationState(args.store, args.signal)
  // Either answer is flushed first, so a source that cannot re-send the manifest may act on it.
  return result.state === 'absent'
    ? { ...result, durableAbsent: true }
    : { ...result, durableCommitted: true }
}

export function getMantadMigrationCatalogState(args: {
  store: Partial<
    Pick<Store, 'getMantadMigrationCatalogState' | 'installMantadMigrationReceivedBlobs'>
  >
  manifest: MantadMigrationManifest
  worktreeHasLiveShells?: WorktreeHasLiveShells
}): MantadMigrationCatalogState {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  const result = args.store.getMantadMigrationCatalogState!(args.manifest)
  if (result.state === 'committed') {
    installReceivedBlobs(args.store, args.manifest, args.worktreeHasLiveShells)
  }
  return result
}

function flushMigrationState(
  store: MantadMigrationCatalogFlushStore,
  signal?: AbortSignal
): Promise<void> {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  return store.flushPendingOrThrowAsync!({
    signal,
    drainToStableGeneration: false
  })
}
