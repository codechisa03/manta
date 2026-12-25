import {
  isRetainedMantadMigrationSourceCutover,
  type MantadMigrationSourceCutover
} from '../../../shared/mantad-migration/mantad-migration-source-cutover'
import {
  getMantadSshDeployment,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { listMantadMigrationSourceCutovers } from '../../persistence/migrating-mantad-catalog/cutover-journals/mantad-migration-cutover-journal'

type MantadManagedPendingMigration = {
  migrationId: string
  environmentId: string
  name: string
  sshTargetId: string
  phase: MantadMigrationSourceCutover['phase']
  startedAt: string
}

/** Unreadable journals must not look like absent migrations. */
export function listPendingManagedMantadMigrations(
  userDataPath: string
): MantadManagedPendingMigration[] {
  return (
    listMantadMigrationSourceCutovers(userDataPath)
      // Committed/retained journals preserve downgrade recovery, not pending migration work.
      .filter(
        (cutover) =>
          cutover.phase !== 'source-retired' && !isRetainedMantadMigrationSourceCutover(cutover)
      )
      .map((cutover) => ({
        migrationId: cutover.migrationId,
        environmentId: cutover.destinationEnvironmentId,
        name: cutover.destinationName,
        sshTargetId: cutover.sshTargetId,
        phase: cutover.phase,
        startedAt: cutover.startedAt
      }))
  )
}

export function findIncompleteManagedMantadMigration(
  userDataPath: string,
  environmentId: string
): MantadManagedPendingMigration | null {
  return (
    listPendingManagedMantadMigrations(userDataPath).find(
      (migration) => migration.environmentId === environmentId
    ) ?? null
  )
}

export function environmentMatchesManagedMantadCutover(
  environment: KnownRuntimeEnvironment,
  cutover: MantadMigrationSourceCutover
): boolean {
  const deployment = getMantadSshDeployment(environment)
  return (
    environment.id === cutover.destinationEnvironmentId &&
    environment.name === cutover.destinationName &&
    deployment?.sshTargetId === cutover.sshTargetId &&
    deployment.sshTargetGeneration === cutover.sshTargetGeneration
  )
}
