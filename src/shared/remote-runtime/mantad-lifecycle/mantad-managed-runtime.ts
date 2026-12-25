import type { PublicKnownRuntimeEnvironment } from '../host-catalog/runtime-environments'
import type { MantadTerminalCensus } from './mantad-terminal-census'
import type { MantadMigrationBlocker } from '../../mantad-migration/mantad-migration-preflight'
import type { MantadMigrationSourceCutoverPhase } from '../../mantad-migration/mantad-migration-source-cutover'
import type { MantadDaemonRetirementVerdict } from './mantad-stop-request'
import type { SshManagedServerLinkedProject } from '../ssh/ssh-types'
import type { MantadStaleLockEvidence } from './mantad-stale-lock-reclaim'

export const MANTAD_MANAGED_REMOTE_PORT = 6_768

/** Refused because terminals are, or may be, still running on the host. */
export type MantadManagedRefusal = {
  outcome: 'refused'
  verdict: 'live' | 'unverifiable'
  code: string
  reason: string
  /** Only saved state blocks, which a confirmed "Move anyway" leaves on this desktop. */
  canLeaveBehind?: true
}

export type MantadManagedDeferral = {
  outcome: 'deferred'
  candidateVersion: string
  code: string
  reason: string
  /** False when force cannot make the rejected lifecycle transition safe. */
  forceable?: boolean
  /** Counted live terminals Update anyway carries across; absent when uncounted. */
  liveTerminals?: number
  firstBlockingChatTitle?: string
}

/** Counted terminals the daemon carries across. */
export const MANTAD_UPDATE_TERMINALS_RUNNING_CODE = 'mantad_update_terminals_running'
/** The incumbent can hand back current chats but cannot pause new messages. */
export const MANTAD_UPDATE_LEGACY_CHATS_CODE = 'mantad_update_legacy_chats'

/** Deferrals over a census no daemon answered; force passes them only once the candidate proves no daemon is running. */
const MANTAD_UPDATE_UNCOUNTED_TERMINALS_CODES: ReadonlySet<string> = new Set([
  'mantad_update_terminal_census_unavailable',
  'mantad_update_daemon_protocol_unverifiable'
])

/** The host reported chats it could not safely carry through this restart. */
export const MANTAD_UPDATE_CHATS_RUNNING_CODE = 'mantad_update_chats_running'
/** The server did not count its chats (older builds don't), so passing live terminals may end some. */
export const MANTAD_UPDATE_CHATS_UNCOUNTED_CODE = 'mantad_update_chats_uncounted'

export function isMantadUpdateChatsDeferral(code: string): boolean {
  return (
    code === MANTAD_UPDATE_CHATS_RUNNING_CODE ||
    code === MANTAD_UPDATE_CHATS_UNCOUNTED_CODE ||
    code === MANTAD_UPDATE_LEGACY_CHATS_CODE
  )
}

/** Forcing these may end terminals the server runs itself, so the user confirms that first. */
export function isMantadUncountedTerminalsDeferral(code: string): boolean {
  return MANTAD_UPDATE_UNCOUNTED_TERMINALS_CODES.has(code)
}

/** The confirmation an Update anyway needs after a deferred update, or null when force cannot pass it. */
export function mantadUpdateAnywayConfirmation(
  result: { outcome: string } | MantadManagedDeferral
): 'counted' | 'uncounted' | 'legacy-chats' | null {
  if (result.outcome !== 'deferred' || !('code' in result) || result.forceable !== true) {
    return null
  }
  if (result.code === MANTAD_UPDATE_TERMINALS_RUNNING_CODE) {
    return 'counted'
  }
  if (result.code === MANTAD_UPDATE_LEGACY_CHATS_CODE) {
    return 'legacy-chats'
  }
  return isMantadUncountedTerminalsDeferral(result.code) ? 'uncounted' : null
}

/** Update anyway is bound to the confirmed incumbent and preserves normal version checks. */
export type MantadManagedPastLiveTerminals = {
  incumbentVersion: string | null
  /** The terminal count was unknown; the user accepted that terminals the server runs itself end. */
  uncounted?: true
  /** Only a dedicated warning covers messages sent during a legacy chat handoff. */
  legacyChatHandoff?: true
}

export function mantadUpdateConsent(
  incumbentVersion: string | null,
  confirmation: NonNullable<ReturnType<typeof mantadUpdateAnywayConfirmation>>
): MantadManagedPastLiveTerminals {
  switch (confirmation) {
    case 'legacy-chats':
      return { incumbentVersion, legacyChatHandoff: true }
    case 'uncounted':
      return { incumbentVersion, uncounted: true }
    case 'counted':
      return { incumbentVersion }
  }
}

export function readMantadUpdateConsent(value: unknown): MantadManagedPastLiveTerminals | undefined {
  if (!value || typeof value !== 'object' || !('incumbentVersion' in value)) {
    return undefined
  }
  const { incumbentVersion } = value
  const uncounted = 'uncounted' in value && value.uncounted === true
  const legacy = 'legacyChatHandoff' in value && value.legacyChatHandoff === true
  if (
    (typeof incumbentVersion !== 'string' && incumbentVersion !== null) ||
    (uncounted && legacy)
  ) {
    return undefined
  }
  return mantadUpdateConsent(
    incumbentVersion,
    legacy ? 'legacy-chats' : uncounted ? 'uncounted' : 'counted'
  )
}

export type MantadManagedDeployResult =
  | {
      outcome: 'created' | 'updated' | 'already-current'
      environment: PublicKnownRuntimeEnvironment
      activeVersion: string
    }
  | MantadManagedDeferral

export type MantadManagedRollbackResult =
  | {
      outcome: 'rolled-back'
      environment: PublicKnownRuntimeEnvironment
      activeVersion: string
      discarded: string[]
    }
  | { outcome: 'refused' | 'failed'; code: string; reason: string }

/** A recovery that needs the operator to accept restoring a snapshot over changed state. */
export const MANTAD_RECOVERY_CHANGED_STATE_CODE = 'mantad_recovery_changed_state'

export type MantadManagedRecoveryResult =
  | { outcome: 'none' }
  | { outcome: 'pending'; code: string; reason: string }
  | {
      outcome: 'recovered'
      resolution: 'committed' | 'restored-incumbent'
      activeVersion: string | null
      environment: PublicKnownRuntimeEnvironment
    }
  | MantadManagedRefusal

/** Only a proven `exited` unlinks the server locally; anything less keeps it linked. */
export type MantadManagedStopResult =
  | {
      outcome: 'unlinked'
      verdict: 'exited'
      environmentId: string
      sshTargetId: string
      stoppedVersion: string | null
      retirement: MantadDaemonRetirementVerdict | null
    }
  | MantadManagedRefusal

/** Refuse restart with live or unverifiable terminals: the daemon outlives mantad and retains its inherited environment. */
export type MantadManagedRestartResult =
  | { outcome: 'restarted'; environmentId: string }
  | { outcome: 'terminals-running'; liveSessions: number | null; liveRelays?: number | null }
  | { outcome: 'not-restarted'; reason: string }

/** A dry run, or a confirmation pinned to the lock record that dry run showed. */
export type MantadManagedStaleLockReclaimRequest =
  | { yes: false }
  | { yes: true; expectNonce: string }

/** `mantad --reclaim-stale-lock` run on a managed host's active slot (#32177). */
export type MantadManagedStaleLockReclaimResult =
  | {
      status: 'none' | 'eligible' | 'refused'
      message: string
      lockPath: string
      evidence?: MantadStaleLockEvidence
    }
  /** `notRestarted` says why the server did not start again once its lock was cleared. */
  | {
      status: 'reclaimed'
      environmentId: string
      message: string
      lockPath: string
      /** The record the reclaim acted on. */
      evidence?: MantadStaleLockEvidence
      notRestarted?: string
    }
  /** No remote reclaim occurred. reclaimWithoutPin requires manual reclaim because the host cannot pin confirmation;
   * otherwise lockPath names the lock to delete manually. */
  | { status: 'unsupported'; message: string; lockPath?: string; reclaimWithoutPin?: true }
  /** The slot runs the command but gave no answer this client understands; nothing is known. */
  | { status: 'no-answer'; message: string }
  /** Another lifecycle step holds the host; nothing changed. */
  | { status: 'busy'; message: string }

/** Forget only unlinks this desktop; an unreachable server may still run, so its verdict remains unverifiable. */
export type MantadManagedForgetResult =
  | {
      outcome: 'forgotten'
      verdict: 'unverifiable'
      environmentId: string
      /** Absent for a WSL host, which Manta reaches without SSH. */
      sshTargetId?: string
    }
  | MantadManagedRefusal

export type MantadManagedCancelStopResult =
  | { outcome: 'none' }
  /** The stop was withdrawn before mantad acted on it; the server keeps serving. */
  | { outcome: 'canceled'; activeVersion: string }
  /** mantad had already exited; finish with stop to unlink the server. */
  | { outcome: 'already-stopped' }
  | MantadManagedRefusal

export type MantadManagedRuntimeStatus = {
  environmentId: string
  sshTargetId: string
  activeVersion: string | null
  previousVersion: string | null
  activatedAt: string | null
  rollbackAvailable: boolean
  recovery:
    | {
        operation: 'activate'
        phase:
          | 'prepared'
          | 'stop-requested'
          | 'incumbent-stopped'
          | 'snapshot-captured'
          | 'candidate-ready'
        version: string
        startedAt: string
      }
    | {
        operation: 'rollback'
        phase:
          | 'prepared'
          | 'incumbent-stopped'
          | 'rescue-captured'
          | 'rollback-state-restored'
          | 'target-ready'
        version: string
        startedAt: string
      }
    | {
        operation: 'decommission'
        phase: 'prepared' | 'stop-dispatched' | 'process-exited'
        version: string
        startedAt: string
      }
    | null
  /** Terminals the daemon runs; `null` counts are unverifiable and block updates and stops. */
  terminals: MantadTerminalCensus
  /** An unfinished dormant migration into this server; a rollback is refused while it runs. */
  migration: {
    migrationId: string
    phase: MantadMigrationSourceCutoverPhase
    startedAt: string
  } | null
  /** The last update this client deferred for this server, cleared once one goes through. */
  deferredUpdate: (MantadManagedDeferral & { deferredAt: string }) | null
  /** The Manta release that activated `activeVersion`; absent when unknown or from older desktops. */
  activeAppVersion?: string | null
  /** This desktop's bundled build when Update would move the host to it; absent from older desktops. */
  availableUpdate?: string | null
}

/** True when this desktop can update the host now: no recovery or migration, and a build to move to. */
export function mantadManagedStatusOffersUpdate(status: MantadManagedRuntimeStatus): boolean {
  return (
    status.recovery === null &&
    status.migration === null &&
    Boolean(status.availableUpdate || status.deferredUpdate)
  )
}

export type MantadManagedConversionResult =
  | {
      /** Committed on the server and retired from the SSH host. */
      outcome: 'converted'
      environment: PublicKnownRuntimeEnvironment
      migrationId: string
      /** Projects the server already held, so this desktop's own state for them did not move. */
      linkedProjects?: SshManagedServerLinkedProject[]
      /** Moved automations the server would not re-enable; they stay off there. */
      automationsLeftDisabled?: number
    }
  | MantadManagedDeferral
  | MantadManagedRefusal

export type MantadManagedPendingMigrationRow = {
  migrationId: string
  environmentId: string
  name: string
  sshTargetId: string
  phase: MantadMigrationSourceCutoverPhase
  startedAt: string
}

export type MantadDeltaMoveRow = {
  kind: 'repository' | 'folder-workspace' | 'project-group'
  id: string
  label: string
}

/** What moving a host's newer projects would add, and what the server will keep as it is. */
export type MantadDeltaMovePreview = {
  sshTargetId: string
  environmentId: string
  added: MantadDeltaMoveRow[]
  /** Projects an older build changed or removed; the server keeps its own copy of these. */
  notReflected: { edited: MantadDeltaMoveRow[]; removed: MantadDeltaMoveRow[] }
  blockers: MantadMigrationBlocker[]
}

export type MantadDeltaMoveResult =
  | { outcome: 'moved'; migrationId: string }
  | { outcome: 'refused'; code: string; reason: string; blockers?: MantadMigrationBlocker[] }
