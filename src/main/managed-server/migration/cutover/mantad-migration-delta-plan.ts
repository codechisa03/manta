/** Subtract earlier migrations' currently retained rows/state; export only additions. Never merge overlapping old source copies over server-owned state. */
import type {
  MantadDeltaMovePreview,
  MantadDeltaMoveRow
} from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import type {
  MantadMigrationCatalogPayload,
  MantadMigrationManifest
} from '../../../../shared/mantad-migration/mantad-migration-manifest'
import {
  isRetainedMantadMigrationSourceCutover,
  type MantadMigrationSourceCutover
} from '../../../../shared/mantad-migration/mantad-migration-source-cutover'

import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { Store } from '../../../persistence/loading-store/store'
import { collectMantadMigrationSourceCatalog } from '../../../persistence/migrating-mantad-catalog/source/catalog/mantad-source-catalog'
import { listMantadMigrationCutoverChainForTarget } from '../../../persistence/migrating-mantad-catalog/cutover-journals/mantad-migration-cutover-journal'
import {
  createMantadMigrationManifest,
  mantadMigrationCatalogIds,
  type MantadMigrationCatalogIds
} from '../../../persistence/migrating-mantad-catalog/source/catalog/mantad-migration-manifest-export'
import type { MantadMigrationSnapshotSource } from '../transfers/mantad-migration-snapshot-coordinator'
import { collectUntransferredDependentBlockers } from '../../../ssh/targets/ssh-target-mantad-dependents'
import type { MantadMigrationPreflightStore } from '../../../ssh/targets/ssh-target-mantad-preflight'

export type MantadDeltaSourceStore = MantadMigrationPreflightStore & MantadMigrationSnapshotSource

export function unfinishedMantadDelta(
  chain: readonly MantadMigrationSourceCutover[]
): MantadMigrationSourceCutover | null {
  const head = chain.at(-1)
  return head?.supersedesMigrationId &&
    head.phase !== 'source-retired' &&
    !isRetainedMantadMigrationSourceCutover(head)
    ? head
    : null
}

export function committedMantadMigrationChain(
  chain: readonly MantadMigrationSourceCutover[]
): MantadMigrationSourceCutover[] {
  return (unfinishedMantadDelta(chain) ? chain.slice(0, -1) : chain).filter(
    (cutover) => cutover.phase === 'destination-committed' || cutover.phase === 'source-retired'
  )
}

export function mantadDeltaSourceStore(
  store: Store,
  target: SshTarget,
  moved: readonly MantadMigrationSourceCutover[],
  /** Older interrupted deltas may still include server-owned groups. */
  journaled?: MantadMigrationManifest
): MantadDeltaSourceStore {
  const ids = mantadMigrationCatalogIds(moved.map((cutover) => cutover.manifest.payload))
  // Never move projects/groups already owned through earlier links.
  const linked = moved.flatMap((cutover) => cutover.linkedRepositoryIds ?? [])
  const linkedGroups = moved.flatMap((cutover) => cutover.linkedProjectGroupIds ?? [])
  const linkedFolders = moved.flatMap((cutover) => cutover.linkedFolderWorkspaceIds ?? [])
  // New rows reference server-owned groups; exporting retained copies could overwrite newer server edits.
  const serverGroups = new Set([...ids.projectGroupIds, ...linkedGroups])
  const exported = new Set(journaled?.payload.projectGroups.map((group) => group.id))
  return mantadSourceStoreWithout(
    store,
    target,
    {
      ...ids,
      repositoryIds: new Set([...ids.repositoryIds, ...linked]),
      folderWorkspaceIds: new Set([...ids.folderWorkspaceIds, ...linkedFolders]),
      projectGroupIds: serverGroups
    },
    moved.at(-1)?.destinationEnvironmentId,
    new Set([...serverGroups].filter((id) => !exported.has(id)))
  )
}

export function mantadSourceStoreWithout(
  store: Store,
  target: SshTarget,
  owned: MantadMigrationCatalogIds,
  destinationEnvironmentId: string | undefined,
  /** Groups the server's record wins for: never exported, even while a moving row sits in one. */
  serverGroupIds: ReadonlySet<string> = new Set()
): MantadDeltaSourceStore {
  const ownedNow = createMantadMigrationManifest(store, target, {
    destinationEnvironmentId,
    onlyCatalog: owned
  })
  const view = store.createMantadMigrationDeltaView(ownedNow)
  return {
    ...view,
    serverOwnedProjectGroupIds: serverGroupIds,
    getSshTarget: (id) => store.getSshTarget(id),
    getSshRemotePtyLeases: (id) => store.getSshRemotePtyLeases(id),
    readMantadMigrationSourceSnapshotChunk: (...args) =>
      store.readMantadMigrationSourceSnapshotChunk(...args)
  }
}

export type MantadDeltaMovePlan = MantadDeltaMovePreview & {
  manifest: MantadMigrationManifest
  moved: MantadMigrationSourceCutover[]
  head: MantadMigrationSourceCutover
  resumes: MantadMigrationSourceCutover | null
  source: MantadDeltaSourceStore
}

export function planMantadDeltaMove(
  userDataPath: string,
  store: Store,
  target: SshTarget,
  options: { migrationId?: string; now?: () => Date } = {}
): MantadDeltaMovePlan {
  const environmentId = target.mantadFence?.environmentId
  if (!environmentId || !target.mantadFence?.sourceChangedAt) {
    throw new Error('mantad_delta_not_changed')
  }
  const chain = listMantadMigrationCutoverChainForTarget(userDataPath, target.id)
  const resumes = unfinishedMantadDelta(chain)
  const moved = committedMantadMigrationChain(chain)
  const head = chain.at(resumes ? -2 : -1)
  if (
    !head ||
    !isRetainedMantadMigrationSourceCutover(head) ||
    moved.at(-1)?.migrationId !== head.migrationId
  ) {
    throw new Error('mantad_delta_no_retained_migration')
  }
  const source = mantadDeltaSourceStore(store, target, moved, resumes?.manifest)
  const manifest =
    resumes?.manifest ??
    createMantadMigrationManifest(source, target, {
      migrationId: options.migrationId,
      now: options.now,
      destinationEnvironmentId: environmentId
    })
  const current = collectMantadMigrationSourceCatalog(store, target)
  return {
    sshTargetId: target.id,
    environmentId,
    added: catalogRows(manifest.payload),
    notReflected: notReflected(
      current,
      moved.map((cutover) => cutover.manifest.payload)
    ),
    blockers: collectUntransferredDependentBlockers(source, manifest),
    manifest,
    moved,
    head,
    resumes,
    source
  }
}

function catalogRows(catalog: MantadMigrationCatalogPayload): MantadDeltaMoveRow[] {
  return [
    ...catalog.repositories.map((row) => ({
      kind: 'repository' as const,
      id: row.id,
      label: row.displayName
    })),
    ...catalog.folderWorkspaces.map((row) => ({
      kind: 'folder-workspace' as const,
      id: row.id,
      label: row.name
    })),
    ...catalog.projectGroups.map((row) => ({
      kind: 'project-group' as const,
      id: row.id,
      label: row.name
    }))
  ]
}

/** Rows earlier migrations moved that an older build has since changed or removed. */
function notReflected(
  current: MantadMigrationCatalogPayload,
  movedPayloads: readonly MantadMigrationCatalogPayload[]
): MantadDeltaMovePreview['notReflected'] {
  const latestMoved = new Map<string, { row: MantadDeltaMoveRow; identity: string }>()
  for (const payload of movedPayloads) {
    for (const row of catalogRows(payload)) {
      latestMoved.set(`${row.kind}:${row.id}`, { row, identity: identityOf(payload, row) })
    }
  }
  const currentByKey = new Map(
    catalogRows(current).map((row) => [`${row.kind}:${row.id}`, identityOf(current, row)])
  )
  const edited: MantadDeltaMoveRow[] = []
  const removed: MantadDeltaMoveRow[] = []
  for (const [key, moved] of latestMoved) {
    const identity = currentByKey.get(key)
    if (identity === undefined) {
      removed.push(moved.row)
    } else if (identity !== moved.identity) {
      edited.push(moved.row)
    }
  }
  return { edited, removed }
}

function identityOf(catalog: MantadMigrationCatalogPayload, row: MantadDeltaMoveRow): string {
  switch (row.kind) {
    case 'repository': {
      const repo = catalog.repositories.find((entry) => entry.id === row.id)
      return `${repo?.path}\0${repo?.displayName}`
    }
    case 'folder-workspace': {
      const folder = catalog.folderWorkspaces.find((entry) => entry.id === row.id)
      return `${folder?.folderPath}\0${folder?.name}`
    }
    case 'project-group':
      return catalog.projectGroups.find((entry) => entry.id === row.id)?.name ?? ''
  }
}
