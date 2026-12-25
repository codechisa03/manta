import {
  redactRuntimeEnvironment,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'

import type { MantadManagedRollbackResult } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import { probeActiveMantadReadiness } from '../activation/mantad-active-readiness'
import { CURRENT_MANTAD_DAEMON_PROTOCOL } from '../activation/mantad-daemon-protocol-crossing'
import {
  managedMantadInstallDir,
  managedMantadSlot,
  resolveLinkedMantadContext
} from './mantad-managed-runtime-context'

import { readRemoteMantadBuildHash } from '../install/mantad-remote-build-hash'
import { rollbackMantad } from '../install/mantad-remote-rollback'
import { collectManagedTerminalCensus } from './mantad-terminal-census-client'
import { updateTerminalCounts } from '../activation/mantad-fenced-stop'
import { rollbackLiveChatRefusal } from './mantad-rollback-admission'
import { findIncompleteManagedMantadMigration } from './mantad-managed-migration-status'
import { latestMantadMigrationInto } from '../../persistence/migrating-mantad-catalog/cutover-journals/mantad-migration-rollback-mark'
import { refreshMaintainedMantadPairing } from './mantad-maintenance-pairing-refresh'

import {
  type LifecycleArgs,
  withManagedMantadLifecycle,
  followLaunchedServerPort
} from './mantad-managed-lifecycle'

export async function rollbackManagedMantadEnvironment(
  userDataPath: string,
  args: LifecycleArgs
): Promise<MantadManagedRollbackResult> {
  return await withManagedMantadLifecycle(
    userDataPath,
    args.selector,
    async ({ environment, deployment }) => {
      const context = await resolveLinkedMantadContext(environment, deployment, args.signal)
      const record = context.activationRecord
      const target = record.previous
      if (!target) {
        return {
          outcome: 'refused',
          code: 'mantad_rollback_no_target',
          reason: 'This server has no previous version to roll back to.'
        }
      }
      const crossing = migrationRollbackRefusal(userDataPath, environment, record.activatedAt)
      if (crossing) {
        return crossing
      }
      const slot = managedMantadSlot(context, deployment.remotePort, args.signal)
      const targetDir = managedMantadInstallDir(context, target)
      const { countFirst, ...recount } = updateTerminalCounts((options) =>
        collectManagedTerminalCensus(userDataPath, environment, record, undefined, options)
      )
      // Recount under lock before rollback stop; this initial census closes no admission.
      const census = await countFirst()
      const chats = rollbackLiveChatRefusal(census)
      if (chats) {
        return chats
      }
      // Require idle because this client cannot prove the older build's daemon protocol attaches to live terminals.
      if (census.liveSessions !== 0) {
        return {
          outcome: 'refused',
          code:
            census.liveSessions === null
              ? 'mantad_rollback_census_unavailable'
              : 'mantad_rollback_terminals_running',
          reason:
            census.liveSessions === null
              ? 'The server could not count its terminals and kept chats. Retry when it answers.'
              : 'Close any terminals or kept chats on this server before rolling it back.'
        }
      }
      const targetBuildHash = await readRemoteMantadBuildHash(slot, targetDir)
      const result = await rollbackMantad({
        ...slot,
        record,
        census,
        ...recount,
        targetBuildHash,
        targetDaemonProtocol: CURRENT_MANTAD_DAEMON_PROTOCOL
      })
      if (result.outcome !== 'rolled-back') {
        return result
      }
      const readiness = await probeActiveMantadReadiness(
        { ...slot, remoteInstallDir: targetDir },
        { buildHash: targetBuildHash, fullVersion: result.target }
      )
      const updated = await refreshMaintainedMantadPairing(userDataPath, environment.id, readiness)
      await followLaunchedServerPort(userDataPath, environment.id)
      return {
        outcome: 'rolled-back',
        environment: redactRuntimeEnvironment(updated),
        activeVersion: result.target,
        discarded: result.discarded
      }
    }
  )
}

/** A post-activation migration is absent from the rollback snapshot; restoring it would discard imported state. */
function migrationRollbackRefusal(
  userDataPath: string,
  environment: KnownRuntimeEnvironment,
  activatedAt: string | null
): MantadManagedRollbackResult | null {
  if (findIncompleteManagedMantadMigration(userDataPath, environment.id)) {
    return {
      outcome: 'refused',
      code: 'mantad_rollback_migration_in_progress',
      reason: 'A migration into this server is still running. Finish it before rolling back.'
    }
  }
  const migratedAt = latestMantadMigrationInto(userDataPath, environment)
  if (migratedAt && (activatedAt === null || Date.parse(activatedAt) < Date.parse(migratedAt))) {
    return {
      outcome: 'refused',
      code: 'mantad_rollback_crosses_migration',
      reason:
        "The previous version's state predates the projects migrated onto this server; " +
        'rolling back would lose them. Deploy forward instead.'
    }
  }
  return null
}
