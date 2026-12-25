/** Persist journal, fence, then profile flush before remote calls. Crashes may leave a non-authoritative stale journal; a fence without a journal requires destination evidence before release. */
import { randomUUID } from 'node:crypto'
import { getManagedMantadFenceEnvironmentId } from '../../../shared/remote-runtime/ssh/managed-mantad-ssh-owner'
import type { MantadMigrationBlocker } from '../../../shared/mantad-migration/mantad-migration-preflight'
import {
  MANTAD_MIGRATION_SOURCE_CUTOVER_VERSION,
  type MantadMigrationSourceCutover
} from '../../../shared/mantad-migration/mantad-migration-source-cutover'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { assertMantadMigrationRequestFits } from '../../managed-server/migration/catalog/mantad-migration-request-budget'
import { createMantadMigrationManifest } from '../../persistence/migrating-mantad-catalog/source/catalog/mantad-migration-manifest-export'
import {
  findMantadMigrationSourceCutoverForTarget,
  removeMantadMigrationSourceCutover,
  writeMantadMigrationSourceCutover
} from '../../persistence/migrating-mantad-catalog/cutover-journals/mantad-migration-cutover-journal'
import {
  confirmMantadMigrationTerminalsUnderFence,
  type MantadMigrationTerminalVerdict
} from './mantad-migration-terminal-gate'
import type { SshTargetMantadClaims } from '../targets/ssh-target-mantad-claims'
import {
  isBlockingMantadMigrationBlocker,
  preflightMantadMigrationExport,
  type MantadMigrationPreflightStore
} from '../targets/ssh-target-mantad-preflight'
import { mantadMigrationRefusalReason } from '../../managed-server/migration/cutover/mantad-migration-refusal-reason'
import {
  preservesMantadMigrationBridgedPanes,
  type MantadMigrationPaneLeasePredicate
} from './mantad-migration-bridged-panes'

export const MANTAD_MIGRATION_LEAVE_BEHIND_TERMINALS = 'mantad_migration_leave_behind_terminals'
export const MANTAD_MIGRATION_LEAVE_BEHIND_TERMINALS_REASON =
  'Move anyway needs every terminal on this host closed first, and Manta could not confirm they all exited. Close them, or end them on the host, then connect again.'

export type MantadMigrationFenceState =
  | { state: 'none' }
  | { state: 'fenced'; cutover: MantadMigrationSourceCutover }
  /** Empty-host deploys record provisioning intent instead of a migration journal. */
  | { state: 'owned-by-deploy'; environmentId: string }
  /** Unexplained ownership requires recovery, never automatic release. */
  | { state: 'fenced-unverifiable'; environmentId: string }
  /** Stale journals grant no staging authority. */
  | { state: 'stale-journal'; cutover: MantadMigrationSourceCutover }

/** Throws when the journal cannot be read: an unreadable record keeps the host fenced. */
export function resolveMantadMigrationFence(
  userDataPath: string,
  target: SshTarget
): MantadMigrationFenceState {
  const cutover = findMantadMigrationSourceCutoverForTarget(userDataPath, target.id)
  const ownerEnvironmentId = getManagedMantadFenceEnvironmentId(target)
  if (cutover) {
    return ownerEnvironmentId === cutover.destinationEnvironmentId &&
      target.generation === cutover.sshTargetGeneration
      ? { state: 'fenced', cutover }
      : { state: 'stale-journal', cutover }
  }
  if (!ownerEnvironmentId) {
    return { state: 'none' }
  }
  return target.mantadProvisioning
    ? { state: 'owned-by-deploy', environmentId: ownerEnvironmentId }
    : { state: 'fenced-unverifiable', environmentId: ownerEnvironmentId }
}

export type MantadMigrationFenceResult =
  | { outcome: 'fenced'; cutover: MantadMigrationSourceCutover; resumed: boolean }
  | {
      outcome: 'refused'
      verdict: 'live' | 'unverifiable'
      code: string
      reason: string
      blockers?: MantadMigrationBlocker[]
    }

export async function fenceMantadMigrationSource(args: {
  userDataPath: string
  store: MantadMigrationPreflightStore
  claims: SshTargetMantadClaims
  targetId: string
  destinationEnvironmentId: string
  destinationName: string
  terminalProof: MantadMigrationTerminalVerdict
  isBridgedPaneLease?: MantadMigrationPaneLeasePredicate
  now?: () => Date
  signal?: AbortSignal
}): Promise<MantadMigrationFenceResult> {
  const target = args.store.getSshTarget(args.targetId)
  if (!target) {
    return refuse('unverifiable', 'mantad_migration_target_not_found', 'The SSH host is gone.')
  }
  const existing = resolveMantadMigrationFence(args.userDataPath, target)
  if (existing.state === 'fenced') {
    return existing.cutover.destinationEnvironmentId === args.destinationEnvironmentId
      ? { outcome: 'fenced', cutover: existing.cutover, resumed: true }
      : refuse('live', 'mantad_migration_in_progress', 'Another migration holds this SSH host.')
  }
  if (existing.state !== 'none') {
    return refuse(
      'unverifiable',
      `mantad_migration_${existing.state.replaceAll('-', '_')}`,
      fenceStateReason(existing)
    )
  }
  const proof = args.terminalProof
  if (proof.verdict !== 'exited' && proof.verdict !== 'bridged') {
    return refuse(proof.verdict, 'mantad_migration_terminals', proof.reason)
  }
  const preflight = preflightMantadMigrationExport(
    args.store,
    target.id,
    undefined,
    proof.verdict === 'bridged' ? proof.bridgedPtyIds : []
  )
  if (!preflight.claimable) {
    return {
      ...refuse(
        // Only a proven blocker reads live; one that is merely unanswered stays unverifiable.
        preflight.blockers
          .filter(isBlockingMantadMigrationBlocker)
          .every((blocker) => blocker.category === 'live-or-unverifiable')
          ? 'unverifiable'
          : 'live',
        'mantad_migration_preflight_blocked',
        mantadMigrationRefusalReason(preflight.blockers)
      ),
      blockers: preflight.blockers
    }
  }
  const generation = args.claims.ensureGeneration(target.id)
  const now = (args.now ?? (() => new Date()))().toISOString()
  const manifest = createMantadMigrationManifest(
    args.store,
    { ...target, generation },
    { migrationId: randomUUID(), destinationEnvironmentId: args.destinationEnvironmentId }
  )
  if (
    proof.verdict === 'bridged' &&
    target.managedServerLeaveBehind &&
    !preservesMantadMigrationBridgedPanes(
      manifest.payload,
      args.store.getSshRemotePtyLeases(target.id),
      proof.bridgedPtyIds,
      args.isBridgedPaneLease
    )
  ) {
    return refuse(
      proof.relayVerdict,
      MANTAD_MIGRATION_LEAVE_BEHIND_TERMINALS,
      MANTAD_MIGRATION_LEAVE_BEHIND_TERMINALS_REASON
    )
  }
  // Reject before journaling so an unsendable manifest cannot pin the fence.
  assertMantadMigrationRequestFits({ manifest })
  const cutover: MantadMigrationSourceCutover = {
    version: MANTAD_MIGRATION_SOURCE_CUTOVER_VERSION,
    migrationId: manifest.migrationId,
    phase: 'source-fenced',
    startedAt: now,
    updatedAt: now,
    destinationEnvironmentId: args.destinationEnvironmentId,
    destinationName: args.destinationName,
    sshTargetId: target.id,
    sshTargetGeneration: generation,
    manifestSha256: manifest.manifestSha256,
    provenPtyIds: proof.verdict === 'exited' ? proof.provenPtyIds : [],
    ...(proof.verdict === 'bridged' ? { bridgedPtyIds: proof.bridgedPtyIds } : {}),
    // Capture before commit; this journaled export is the evidence of what the destination receives.
    manifest
  }
  writeMantadMigrationSourceCutover(args.userDataPath, cutover)
  args.claims.fenceForMigration(target.id, args.destinationEnvironmentId, generation)
  await args.claims.flush(args.signal)
  // Recheck under fence for terminals started after the original proof.
  const underFence = confirmMantadMigrationTerminalsUnderFence(
    args.store,
    target.id,
    args.terminalProof
  )
  if (underFence.verdict !== 'exited' && underFence.verdict !== 'bridged') {
    await releaseUnstagedFence(args, cutover)
    return refuse(underFence.verdict, 'mantad_migration_terminals', underFence.reason)
  }
  return { outcome: 'fenced', cutover, resumed: false }
}

type FenceReleaseArgs = { userDataPath: string; claims: SshTargetMantadClaims; signal?: AbortSignal }

async function releaseUnstagedFence(
  args: FenceReleaseArgs,
  cutover: MantadMigrationSourceCutover
): Promise<void> {
  if (cutover.phase !== 'source-fenced') {
    throw new Error('mantad_migration_fence_release_after_stage')
  }
  await releaseMantadMigrationFence(args, cutover)
}

/** Drop owner before journal so an interrupted release leaves a harmless stale journal, never unexplained ownership. */
export async function releaseMantadMigrationFence(
  args: FenceReleaseArgs,
  cutover: MantadMigrationSourceCutover
): Promise<void> {
  args.claims.release(cutover.sshTargetId, cutover.destinationEnvironmentId)
  await args.claims.flush(args.signal)
  removeMantadMigrationSourceCutover(args.userDataPath, cutover.migrationId)
}

/** Unregistered destinations could stage nothing; registered destinations must prove durable abort instead. */
export async function releaseUndeployedMigrationFence(args: {
  userDataPath: string
  claims: SshTargetMantadClaims
  targetId: string
  isDestinationRegistered: (environmentId: string) => boolean | Promise<boolean>
  signal?: AbortSignal
}): Promise<'released' | 'none'> {
  const cutover = findMantadMigrationSourceCutoverForTarget(args.userDataPath, args.targetId)
  if (!cutover) {
    return 'none'
  }
  if (await args.isDestinationRegistered(cutover.destinationEnvironmentId)) {
    throw new Error('mantad_migration_destination_registered')
  }
  await releaseUnstagedFence(args, cutover)
  return 'released'
}

function fenceStateReason(state: MantadMigrationFenceState): string {
  switch (state.state) {
    case 'owned-by-deploy':
      return 'Manta already runs on this SSH host.'
    case 'fenced-unverifiable':
      return 'This SSH host is held for a migration whose record is missing. Recover it from this host’s Manta server first.'
    case 'stale-journal':
      return 'A migration record names this SSH host but its fence is gone. Resolve that migration first.'
    case 'fenced':
    case 'none':
      return 'This SSH host is not in a state a migration can start from.'
  }
}

function refuse(
  verdict: 'live' | 'unverifiable',
  code: string,
  reason: string
): Extract<MantadMigrationFenceResult, { outcome: 'refused' }> {
  return { outcome: 'refused', verdict, code, reason }
}
