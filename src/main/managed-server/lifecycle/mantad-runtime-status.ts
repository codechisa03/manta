import type { MantadManagedRuntimeStatus } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import { runTargetLifecycle } from '../../ssh/targets/ssh-target-lifecycle-queue'
import type { MantadActivationTransaction } from '../activation/mantad-activation-transaction'
import { readMantadActivationTransaction } from '../activation/mantad-activation-transaction-store'
import {
  requireManagedMantadEnvironment,
  resolveLinkedMantadContext
} from './mantad-managed-runtime-context'
import { currentManagedMantadUpdateDeferral } from './mantad-managed-update-deferrals'
import { findIncompleteManagedMantadMigration } from './mantad-managed-migration-status'
import { collectManagedTerminalCensus } from './mantad-terminal-census-client'
import { UNVERIFIABLE_MANTAD_TERMINAL_CENSUS } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-terminal-census'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { bundledManagedMantadVersion } from './mantad-managed-auto-update'
import { installedFormOfMantad } from './mantad-bun-deploy'
import { availableManagedMantadUpdate } from './mantad-managed-update-decision'

/** Read host records without repairing them. */
export async function getManagedMantadRuntimeStatus(
  userDataPath: string,
  selector: string,
  signal?: AbortSignal,
  options: { terminalCensus?: boolean } = {}
): Promise<MantadManagedRuntimeStatus> {
  const { environment, deployment } = await requireManagedMantadEnvironment(userDataPath, selector)
  const { status, record, context } = await runTargetLifecycle(deployment.sshTargetId, async () => {
    const context = await resolveLinkedMantadContext(environment, deployment, signal)
    const record = context.activationRecord
    const transaction = await readMantadActivationTransaction({
      conn: context.connection,
      host: context.host,
      remoteHome: context.remoteHome,
      signal
    })
    const status: MantadManagedRuntimeStatus = {
      environmentId: environment.id,
      sshTargetId: context.target.id,
      activeVersion: record.active,
      activeAppVersion: record.active ? (record.activeAppVersion ?? null) : null,
      previousVersion: record.previous,
      activatedAt: record.activatedAt,
      rollbackAvailable: Boolean(record.previous && record.snapshot),
      recovery: transaction ? managedRecoveryStatus(transaction) : null,
      terminals:
        options.terminalCensus === false
          ? UNVERIFIABLE_MANTAD_TERMINAL_CENSUS
          : await collectManagedTerminalCensus(userDataPath, environment, record),
      migration: migrationStatus(userDataPath, environment.id),
      deferredUpdate: currentManagedMantadUpdateDeferral(environment.id, record)
    }
    return { status, record, context }
  })
  // Outside the host queue: hashing the local template must not hold up host actions.
  // A local template fault hides only the offer, never the host's status.
  const candidateVersion = await bundledManagedMantadVersion(context.serverTarget)
    .then((bundled) => installedFormOfMantad(context, record, bundled))
    .catch(() => null)
  return {
    ...status,
    availableUpdate: availableManagedMantadUpdate({
      record,
      candidateVersion,
      appVersion: getAppEnvironment().getVersion(),
      deferredCandidateVersion: status.deferredUpdate?.candidateVersion ?? null
    })
  }
}

function managedRecoveryStatus(
  transaction: MantadActivationTransaction
): NonNullable<MantadManagedRuntimeStatus['recovery']> {
  switch (transaction.operation) {
    case 'activate':
      return {
        operation: transaction.operation,
        phase: transaction.phase,
        version: transaction.candidateVersion,
        startedAt: transaction.startedAt
      }
    case 'rollback':
      return {
        operation: transaction.operation,
        phase: transaction.phase,
        version: transaction.targetVersion,
        startedAt: transaction.startedAt
      }
    case 'decommission':
      return {
        operation: transaction.operation,
        phase: transaction.phase,
        version: transaction.activeVersion,
        startedAt: transaction.startedAt
      }
  }
}

function migrationStatus(
  userDataPath: string,
  environmentId: string
): MantadManagedRuntimeStatus['migration'] {
  const migration = findIncompleteManagedMantadMigration(userDataPath, environmentId)
  return migration
    ? { migrationId: migration.migrationId, phase: migration.phase, startedAt: migration.startedAt }
    : null
}
