/** Read-only export preflight: catalog rows and representable dormant state can migrate; ownership, live leases and untransferred dependencies block. */
import { isLiveSshPtyLease } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { Store } from '../../persistence/loading-store/store'
import type {
  MantadMigrationBlocker,
  MantadMigrationPreflight
} from '../../../shared/mantad-migration/mantad-migration-preflight'
import {
  createMantadMigrationManifest,
  type MantadMigrationExportStore
} from '../../persistence/migrating-mantad-catalog/source/catalog/mantad-migration-manifest-export'
import {
  collectTargetCatalogBlockers,
  resolveMantadPreflightTarget
} from './ssh-target-mantad-claims'
import { collectUntransferredDependentBlockers } from './ssh-target-mantad-dependents'
import {
  preservesMantadMigrationBridgedPanes,
  type MantadMigrationPaneLeasePredicate
} from '../migration-source/mantad-migration-bridged-panes'

export type MantadMigrationPreflightStore = MantadMigrationExportStore &
  Pick<
    Store,
    'getSshTarget' | 'getSshRemotePtyLeases' | 'inspectMantadMigrationUntransferredDependencies'
  >

/** `owner` passes the environment's own fence only when its migration journal is on disk. */
export function preflightMantadMigrationExport(
  store: MantadMigrationPreflightStore,
  targetId: string,
  owner?: { environmentId: string; recorded: boolean },
  /** COMPAT(legacy-relay-bridge): leases a bridged proof left running for the bridge. */
  bridgedPtyIds: readonly string[] = []
): MantadMigrationPreflight {
  const resolved = resolveMantadPreflightTarget(store, targetId, owner)
  if ('result' in resolved) {
    return resolved.result
  }
  const { target } = resolved
  const blockers: MantadMigrationBlocker[] = [...collectTargetCatalogBlockers(store, target)]
  const terminalLeases = store
    .getSshRemotePtyLeases(targetId)
    .filter((lease) => isLiveSshPtyLease(lease) && !bridgedPtyIds.includes(lease.ptyId))
    .map(({ ptyId, worktreeId, tabId, leafId, state, updatedAt }) => ({
      ptyId,
      worktreeId,
      tabId,
      leafId,
      state,
      updatedAt
    }))
  if (terminalLeases.length > 0) {
    // A relay PTY cannot move to mantad; its work must finish first.
    blockers.push({
      code: 'mantad_migration_direct_ssh_terminal_leases',
      category: 'live-or-unverifiable',
      terminalLeases
    })
  }
  blockers.push(
    ...collectUntransferredDependentBlockers(store, createMantadMigrationManifest(store, target))
  )
  return {
    targetId,
    targetLabel: target.label,
    claimable: !blockers.some(isBlockingMantadMigrationBlocker),
    blockers
  }
}

/** Confirmed Move anyway can leave saved state, but desktop drafts that cannot be left still block. */
export function leaveBehindClearsMantadMigrationBlockers(
  store: MantadMigrationPreflightStore & Pick<Store, 'createMantadMigrationLeaveBehindView'>,
  targetId: string,
  bridgedPtyIds: readonly string[] = [],
  isBridgedPaneLease?: MantadMigrationPaneLeasePredicate
): boolean {
  const view = store.createMantadMigrationLeaveBehindView(targetId)
  const preflight = preflightMantadMigrationExport(
    {
      ...view,
      getSshTarget: (id) => store.getSshTarget(id),
      getSshRemotePtyLeases: (id) => store.getSshRemotePtyLeases(id)
    },
    targetId,
    undefined,
    bridgedPtyIds
  )
  const target = store.getSshTarget(targetId)
  return (
    preflight.claimable &&
    target !== undefined &&
    preservesMantadMigrationBridgedPanes(
      createMantadMigrationManifest(view, target).payload,
      store.getSshRemotePtyLeases(targetId),
      bridgedPtyIds,
      isBridgedPaneLease
    )
  )
}

/** Only saved state blocks: a confirmed "Move anyway" may leave it on this desktop. */
export function onlyLeavableMantadMigrationBlockers(
  blockers: readonly MantadMigrationBlocker[]
): boolean {
  const blocking = blockers.filter(isBlockingMantadMigrationBlocker)
  return (
    blocking.length > 0 &&
    blocking.every((blocker) => blocker.code === 'mantad_migration_dependent_state')
  )
}

export function isBlockingMantadMigrationBlocker(blocker: MantadMigrationBlocker): boolean {
  return (
    blocker.category !== 'drainable-static-state' &&
    blocker.code !== 'mantad_migration_saved_port_forwards'
  )
}
