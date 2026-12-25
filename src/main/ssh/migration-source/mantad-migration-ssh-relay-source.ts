import { MANTAD_MIGRATION_SSH_RELAY_SOURCE_KIND } from '../../../shared/mantad-migration/mantad-migration-source-kind'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { collectMantadMigrationSourceCatalog } from '../../persistence/migrating-mantad-catalog/source/catalog/mantad-source-catalog'
import type { Store } from '../../persistence/loading-store/store'
import { createMantadMigrationManifest } from '../../persistence/migrating-mantad-catalog/source/catalog/mantad-migration-manifest-export'
import { IDENTITY_MANTAD_MIGRATION_PATH_REWRITER } from '../../persistence/migrating-mantad-catalog/path-rewrite/mantad-migration-path-rewrite'
import type {
  MantadMigrationSource,
  MantadMigrationSourceCutoverPort
} from '../../managed-server/migration/cutover/mantad-migration-source'
import { assertMantadMigrationSourceUnchanged } from './mantad-migration-source-assertions'
import {
  fenceMantadMigrationSource,
  releaseMantadMigrationFence,
  resolveMantadMigrationFence
} from './mantad-migration-source-fence'
import {
  assessMantadMigrationTerminals,
  retireProvenExitedLeases,
  type CensusHostRelayTerminals
} from './mantad-migration-terminal-gate'
import type { SshTargetMantadClaims } from '../targets/ssh-target-mantad-claims'
import type { MantadMigrationPreflightStore } from '../targets/ssh-target-mantad-preflight'
import type { MantadMigrationPaneLeasePredicate } from './mantad-migration-bridged-panes'

type SshRelayCutoverDeps = {
  userDataPath: string
  store: MantadMigrationPreflightStore
  claims: SshTargetMantadClaims
  /** Rebuild copied stores for every check so later edits remain visible. */
  freshSource?: () => MantadMigrationPreflightStore
  signal?: AbortSignal
}

export function sshRelayMigrationCutoverPort(
  deps: SshRelayCutoverDeps
): MantadMigrationSourceCutoverPort {
  return {
    verifyFence: (cutover) =>
      assertMantadMigrationSourceUnchanged(
        { userDataPath: deps.userDataPath, store: deps.freshSource?.() ?? deps.store },
        cutover
      ),
    releaseFence: (cutover) => releaseMantadMigrationFence(deps, cutover)
  }
}

export function createSshRelayMigrationSource(
  deps: SshRelayCutoverDeps & {
    store: MantadMigrationPreflightStore &
      Pick<Store, 'getSshRemotePtyLeases' | 'markSshRemotePtyLease'>
    target: SshTarget
    /** Every relay endpoint on the host's account; without it exit can never be proven. */
    censusHost?: CensusHostRelayTerminals | null
    isBridgedPaneLease?: MantadMigrationPaneLeasePredicate
  }
): MantadMigrationSource {
  const { userDataPath, store, target } = deps
  return {
    ...sshRelayMigrationCutoverPort(deps),
    kind: MANTAD_MIGRATION_SSH_RELAY_SOURCE_KIND,
    journalKey: target.id,
    collectCatalog: () => collectMantadMigrationSourceCatalog(store, target),
    exportManifest: (options = {}) =>
      createMantadMigrationManifest(store, target, {
        ...options,
        rewrite: IDENTITY_MANTAD_MIGRATION_PATH_REWRITER
      }),
    assessTerminals: () => assessMantadMigrationTerminals(store, target.id, deps.censusHost),
    retireProvenExitedTerminals: (proof) => retireProvenExitedLeases(store, target.id, proof),
    resolveFence: () => resolveMantadMigrationFence(userDataPath, target),
    acquireFence: (args) =>
      fenceMantadMigrationSource({
        userDataPath,
        store,
        claims: deps.claims,
        targetId: target.id,
        isBridgedPaneLease: deps.isBridgedPaneLease,
        ...args
      })
  }
}
