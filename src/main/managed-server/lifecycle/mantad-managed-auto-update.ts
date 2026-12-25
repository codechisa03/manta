import {
  planManagedMantadAutoUpdate,
  type ManagedMantadAutoUpdateSkip
} from './mantad-managed-update-decision'
import { MantadCrashLoopError } from './mantad-managed-crash-loop'
import { materializeMantadArtifact } from '../../mantad/artifact-slots/mantad-artifact-materializer'
import {
  MantadArtifactsUnavailableError,
  MantadHostUnsupportedError
} from '../../mantad/diagnostics/mantad-host-unavailable'
import { findIncompleteManagedMantadMigration } from './mantad-managed-migration-status'
import { MANTAD_ACTIVATION_FENCE_BUSY_CODE } from '../activation/mantad-activation-fence-hold'
import { resolveLinkedMantadContext } from './mantad-managed-runtime-context'
import { runManagedMantadUpdate } from './mantad-runtime-maintenance'
import { installedFormOfMantad } from './mantad-bun-deploy'
import { withManagedMantadLifecycle } from './mantad-managed-lifecycle'
import type { MantadUpdateDeferCode } from '../activation/mantad-update-plan'
import { readLocalFullVersion } from '../install/remote-versioned-install'
import { errorMessage } from '../../../shared/errors/error-message'

export type ManagedMantadAutoUpdateOutcome =
  | { outcome: 'skipped'; reason: ManagedMantadAutoUpdateSkip }
  | { outcome: 'updated'; activeVersion: string }
  | { outcome: 'deferred'; code: string; reason: string }
  /** Candidate rejection or update failure; consult host state before assuming the incumbent serves. */
  | { outcome: 'failed'; reason: string }

const WAITING_CODES: ReadonlySet<string> = new Set<
  MantadUpdateDeferCode | typeof MANTAD_ACTIVATION_FENCE_BUSY_CODE
>([
  MANTAD_ACTIVATION_FENCE_BUSY_CODE,
  'mantad_update_terminals_running',
  'mantad_update_terminal_census_unavailable',
  'mantad_update_strands_live_terminals',
  'mantad_update_daemon_protocol_unverifiable',
  'mantad_update_ends_in_process_terminals',
  'mantad_update_chats_running',
  'mantad_update_legacy_chats',
  'mantad_update_chats_uncounted'
])

/** Temporary deferrals retry on later connects; interrupted activations require recovery. */
export function isWaitingMantadUpdateDeferral(code: string): boolean {
  return WAITING_CODES.has(code)
}

export async function autoUpdateManagedMantadEnvironment(
  userDataPath: string,
  args: {
    environmentId: string
    appVersion: string
    /** Read under the lifecycle lock to observe prior overlapping attempts. */
    failedBefore: () => boolean
    onUpdating: () => void
  }
): Promise<ManagedMantadAutoUpdateOutcome> {
  return await withManagedMantadLifecycle(userDataPath, args.environmentId, async (managed) => {
    // Restarting during migration would race cutover staging.
    if (findIncompleteManagedMantadMigration(userDataPath, managed.environment.id)) {
      return { outcome: 'skipped', reason: 'migrating' }
    }
    const context = await resolveLinkedMantadContext(managed.environment, managed.deployment)
    const candidateVersion = await installedFormOfMantad(
      context,
      context.activationRecord,
      await bundledManagedMantadVersion(context.serverTarget)
    )
    const plan = planManagedMantadAutoUpdate({
      record: context.activationRecord,
      candidateVersion,
      appVersion: args.appVersion,
      failedBefore: args.failedBefore()
    })
    if (plan.action === 'skip') {
      return { outcome: 'skipped', reason: plan.reason }
    }
    args.onUpdating()
    let lockedSkip: ManagedMantadAutoUpdateSkip | null = null
    try {
      const result = await runManagedMantadUpdate(userDataPath, managed, context, {
        // Another desktop may activate or stop a newer build during upload; recheck under the fence.
        admitRecord: (record) => {
          const locked = planManagedMantadAutoUpdate({
            record,
            candidateVersion,
            appVersion: args.appVersion,
            failedBefore: false
          })
          if (locked.action === 'update') {
            return null
          }
          lockedSkip = locked.reason
          return `Auto-update skipped under the host fence: ${locked.reason}.`
        }
      })
      if (lockedSkip) {
        return { outcome: 'skipped', reason: lockedSkip }
      }
      if (result.outcome !== 'deferred') {
        return { outcome: 'updated', activeVersion: result.activeVersion }
      }
      return isWaitingMantadUpdateDeferral(result.code)
        ? { outcome: 'deferred', code: result.code, reason: result.reason }
        : { outcome: 'failed', reason: result.reason }
    } catch (error) {
      // The host already runs this build; the brake's reason shows on its server status instead.
      if (error instanceof MantadCrashLoopError) {
        return { outcome: 'skipped', reason: 'current' }
      }
      return { outcome: 'failed', reason: errorMessage(error) }
    }
  })
}

type MantadTarget = Parameters<typeof materializeMantadArtifact>[0]

// Packaged templates cannot change during this session; avoid repeated hashing.
const bundledVersions = new Map<MantadTarget, Promise<string | null>>()

/** This build's mantad version for `target`; null when the build bundles none for it. */
export function bundledManagedMantadVersion(target: MantadTarget): Promise<string | null> {
  let version = bundledVersions.get(target)
  if (!version) {
    version = materializeMantadArtifact(target).then(readLocalFullVersion, (error: unknown) => {
      if (
        error instanceof MantadHostUnsupportedError ||
        error instanceof MantadArtifactsUnavailableError
      ) {
        return null
      }
      throw error
    })
    // A transient local failure must not stick for the session.
    version.catch(() => bundledVersions.delete(target))
    bundledVersions.set(target, version)
  }
  return version
}
