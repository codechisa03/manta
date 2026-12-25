/** Journal only additions made after conversion to the same server; retain the full journal chain and source rows. Stage conflicts leave the changed mark and source intact; uncertain outcomes keep the journal for resume. */
import {
  MANTAD_MIGRATION_SOURCE_CUTOVER_VERSION,
  type MantadMigrationSourceCutover
} from '../../../../shared/mantad-migration/mantad-migration-source-cutover'
import type { MantadDeltaMoveResult } from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import { recordManagedMantadMigration } from '../../../../shared/remote-runtime/host-store/runtime-environment-managed-mantad-store'
import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { Store } from '../../../persistence/loading-store/store'
import {
  abortMantadMigrationCutover,
  commitMantadMigrationDestination,
  type MantadMigrationCutoverContext,
  type MantadMigrationDestinationCatalog
} from './mantad-migration-cutover-coordinator'
import {
  findMantadMigrationSourceCutoverForTarget,
  listMantadMigrationCutoverChainForTarget,
  removeMantadMigrationSourceCutover,
  writeMantadMigrationSourceCutover
} from '../../../persistence/migrating-mantad-catalog/cutover-journals/mantad-migration-cutover-journal'
import {
  committedMantadMigrationChain,
  mantadDeltaSourceStore,
  planMantadDeltaMove,
  unfinishedMantadDelta,
  type MantadDeltaMovePlan
} from './mantad-migration-delta-plan'
import { assertMantadMigrationRequestFits } from '../catalog/mantad-migration-request-budget'
import { retainMantadMigrationSource } from '../../../persistence/migrating-mantad-catalog/retained-source/mantad-migration-source-retention'
import {
  assessMantadMigrationTerminals,
  type MantadMigrationTerminalVerdict,
  retireProvenExitedLeases,
  type CensusHostRelayTerminals
} from '../../../ssh/migration-source/mantad-migration-terminal-gate'
import {
  currentMantadSourceFingerprint,
  mantadCatalogFingerprint,
  unmovedMantadSourceRows,
  withKeptMantadSourceRows
} from '../../../persistence/migrating-mantad-catalog/retained-source/mantad-retained-source'
import { collectMantadMigrationSourceCatalog } from '../../../persistence/migrating-mantad-catalog/source/catalog/mantad-source-catalog'
import type { SshTargetMantadClaims } from '../../../ssh/targets/ssh-target-mantad-claims'
import { mantadMigrationRefusalReason } from './mantad-migration-refusal-reason'
import { errorMessage } from '../../../../shared/errors/error-message'

type MantadDeltaMoveArgs = {
  userDataPath: string
  store: Store
  claims: SshTargetMantadClaims
  target: SshTarget
  environment: KnownRuntimeEnvironment
  /** Build the destination after opening its tunnel: re-pairing during open can replace commit credentials. */
  connectDestination: () => Promise<MantadMigrationDestinationCatalog>
  /** Host census proves exit or identifies terminals preserved by the legacy bridge. */
  censusHost?: CensusHostRelayTerminals | null
  /** Serialize journal-through-commit with all other lifecycle changes to this host. */
  runTargetLifecycle: <T>(targetId: string, operation: () => Promise<T>) => Promise<T>
  now?: () => Date
}

export async function runMantadDeltaMove(args: MantadDeltaMoveArgs): Promise<MantadDeltaMoveResult> {
  const { userDataPath, store, target } = args
  const now = args.now ?? (() => new Date())
  const plan = planMantadDeltaMove(userDataPath, store, target, { now })
  // Capture baseline with the manifest before awaiting so both describe the same source.
  const planned = currentMantadSourceFingerprint(store, target)
  if (!plan.resumes && plan.added.length === 0) {
    return refuse('mantad_delta_nothing_new', 'An older build added nothing new to move.')
  }
  if (plan.blockers.length > 0) {
    return {
      ...refuse('mantad_migration_preflight_blocked', mantadMigrationRefusalReason(plan.blockers)),
      blockers: plan.blockers
    }
  }
  if (!plan.resumes) {
    // Reject before journaling or an unsendable delta could pin the fence permanently.
    assertMantadMigrationRequestFits({ manifest: plan.manifest })
  }
  const terminals = await assessMantadMigrationTerminals(store, target.id, args.censusHost)
  if (terminals.verdict !== 'exited' && terminals.verdict !== 'bridged') {
    return refuse('mantad_migration_terminals', terminals.reason)
  }
  const settled: SettledTerminals = terminals
  retireProvenExitedLeases(store, target.id, terminals)
  return args.runTargetLifecycle(target.id, async () => {
    // Another move may have journaled or finished while waiting for the lifecycle lock.
    const changedAt = store.getSshTarget(target.id)?.mantadFence?.sourceChangedAt
    const head = findMantadMigrationSourceCutoverForTarget(userDataPath, target.id)
    if (!changedAt || head?.migrationId !== (plan.resumes ?? plan.head).migrationId) {
      return refuse('mantad_delta_superseded', 'Another move of this host ran first.')
    }
    // Source remains writable before fencing; edits during census must not silently become the manifest's baseline.
    if (!plan.resumes && planned !== currentMantadSourceFingerprint(store, target)) {
      return refuse(
        'mantad_delta_source_changed',
        'This host changed while the move was starting. Try the move again.'
      )
    }
    const cutover = plan.resumes ?? journalDelta(args, plan, planned, settled, now)
    return commitDelta(args, plan, cutover, changedAt, now)
  })
}

type SettledTerminals = Extract<MantadMigrationTerminalVerdict, { verdict: 'exited' | 'bridged' }>

function journalDelta(
  args: MantadDeltaMoveArgs,
  plan: MantadDeltaMovePlan,
  planned: string,
  terminals: SettledTerminals,
  now: () => Date
): MantadMigrationSourceCutover {
  const timestamp = now().toISOString()
  const cutover: MantadMigrationSourceCutover = {
    version: MANTAD_MIGRATION_SOURCE_CUTOVER_VERSION,
    migrationId: plan.manifest.migrationId,
    phase: 'source-fenced',
    startedAt: timestamp,
    updatedAt: timestamp,
    destinationEnvironmentId: plan.environmentId,
    destinationName: plan.head.destinationName,
    sshTargetId: args.target.id,
    sshTargetGeneration: plan.head.sshTargetGeneration,
    manifestSha256: plan.manifest.manifestSha256,
    provenPtyIds: terminals.verdict === 'exited' ? terminals.provenPtyIds : [],
    // COMPAT(legacy-relay-bridge): a move leaves relay terminals running for the bridge too.
    ...(terminals.verdict === 'bridged' ? { bridgedPtyIds: terminals.bridgedPtyIds } : {}),
    supersedesMigrationId: plan.head.migrationId,
    // Retained rows must match the whole source captured with this manifest.
    sourceBaselineFingerprint: planned,
    manifest: plan.manifest
  }
  writeMantadMigrationSourceCutover(args.userDataPath, cutover)
  return cutover
}

async function commitDelta(
  args: MantadDeltaMoveArgs,
  plan: MantadDeltaMovePlan,
  cutover: MantadMigrationSourceCutover,
  changedAt: string,
  now: () => Date
): Promise<MantadDeltaMoveResult> {
  const { userDataPath, store, target } = args
  // Clear the changed mark and freeze source for the move.
  store.updateSshTarget(target.id, { mantadFence: { environmentId: plan.environmentId } })
  await args.claims.flush()
  // Record before any new/resumed commit so rollback cannot cross the migration.
  await recordManagedMantadMigration(userDataPath, plan.environmentId, now().toISOString())
  let destination: MantadMigrationDestinationCatalog
  try {
    destination = await args.connectDestination()
  } catch (error) {
    // No request reached the server; keep the journal for later resume.
    await restoreChangedMark(args, cutover, changedAt)
    throw error
  }
  const context: MantadMigrationCutoverContext = {
    userDataPath,
    store: plan.source,
    freshSource: () => mantadDeltaSourceStore(store, target, plan.moved, cutover.manifest),
    claims: args.claims,
    destination,
    now
  }
  try {
    const committed = await commitMantadMigrationDestination(context, cutover.migrationId)
    if (committed.phase !== 'destination-committed' && committed.phase !== 'source-retired') {
      throw new Error(`mantad_migration_commit_not_proven:${committed.phase}`)
    }
  } catch (error) {
    const released = await releaseUncommittedDelta(args, context, cutover, changedAt)
    if (released === 'released') {
      return refuse('mantad_delta_refused_by_server', errorMessage(error))
    }
    if (released === 'kept') {
      throw error
    }
  }
  await retainMantadMigrationSource(userDataPath, cutover.migrationId, store, now)
  return { outcome: 'moved', migrationId: cutover.migrationId }
}

/** Release only on proven destination absence; otherwise retain journal for resume. Restore the host's changed mark either way. */
async function releaseUncommittedDelta(
  args: MantadDeltaMoveArgs,
  context: MantadMigrationCutoverContext,
  cutover: MantadMigrationSourceCutover,
  changedAt: string
): Promise<'released' | 'committed' | 'kept'> {
  const restoreMark = (): Promise<void> => restoreChangedMark(args, cutover, changedAt)
  try {
    const result = await abortMantadMigrationCutover(context, cutover.migrationId, async () => {
      // Restore the mark first so a crash during journal removal leaves a resumable marked host.
      await restoreMark()
      removeMantadMigrationSourceCutover(args.userDataPath, cutover.migrationId)
    })
    return result.outcome === 'released' ? 'released' : 'committed'
  } catch {
    await restoreMark()
    return 'kept'
  }
}

async function restoreChangedMark(
  args: Pick<MantadDeltaMoveArgs, 'store' | 'claims'>,
  cutover: MantadMigrationSourceCutover,
  changedAt: string
): Promise<void> {
  args.store.updateSshTarget(cutover.sshTargetId, {
    mantadFence: { environmentId: cutover.destinationEnvironmentId, sourceChangedAt: changedAt }
  })
  await args.claims.flush()
}

/** Keep older-build changes only in retained profile rows. */
export async function keepMantadServerVersion(args: {
  userDataPath: string
  store: Store
  claims: SshTargetMantadClaims
  target: SshTarget
}): Promise<void> {
  const environmentId = args.target.mantadFence?.environmentId
  const chain = listMantadMigrationCutoverChainForTarget(args.userDataPath, args.target.id)
  if (unfinishedMantadDelta(chain)) {
    // Unfinished moves may already have copied rows; only commit/abort can decide.
    throw new Error('mantad_delta_move_unfinished')
  }
  const head = committedMantadMigrationChain(chain).at(-1)
  if (!environmentId || !args.target.mantadFence?.sourceChangedAt || !head) {
    throw new Error('mantad_delta_not_changed')
  }
  const current = collectMantadMigrationSourceCatalog(args.store, args.target)
  const unmoved = unmovedMantadSourceRows(current, committedMantadMigrationChain(chain))
  writeMantadMigrationSourceCutover(args.userDataPath, {
    ...withKeptMantadSourceRows(head, unmoved),
    // Explicit reconcile accepts the current retained source as the new baseline.
    sourceBaselineFingerprint: mantadCatalogFingerprint(current)
  })
  args.store.updateSshTarget(args.target.id, { mantadFence: { environmentId } })
  await args.claims.flush()
}

function refuse(
  code: string,
  reason: string
): Extract<MantadDeltaMoveResult, { outcome: 'refused' }> {
  return { outcome: 'refused', code, reason }
}
