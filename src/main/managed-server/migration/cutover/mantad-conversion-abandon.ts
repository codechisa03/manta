/** Registered destinations must abort/prove empty, then unregister before fence release so later starts cannot reclaim the host. Never-registered destinations held nothing. */
import { removeManagedMantadEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-managed-mantad-store'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { closeMantadManagedTunnel } from '../../lifecycle/mantad-managed-tunnel'
import {
  abortMantadMigrationCutover,
  type MantadMigrationAbortResult,
  type MantadMigrationCutoverContext,
  type MantadMigrationDestinationCatalog
} from './mantad-migration-cutover-coordinator'
import { findMantadMigrationSourceCutoverForTarget } from '../../../persistence/migrating-mantad-catalog/cutover-journals/mantad-migration-cutover-journal'
import {
  releaseMantadMigrationFence,
  releaseUndeployedMigrationFence
} from '../../../ssh/migration-source/mantad-migration-source-fence'

export async function abandonMantadConversion(args: {
  userDataPath: string
  store: MantadMigrationCutoverContext['store']
  claims: MantadMigrationCutoverContext['claims']
  targetId: string
  destinationFor: (environment: KnownRuntimeEnvironment) => MantadMigrationDestinationCatalog
}): Promise<MantadMigrationAbortResult | 'none'> {
  const cutover = findMantadMigrationSourceCutoverForTarget(args.userDataPath, args.targetId)
  // Committed delta chains resolve only through the delta flow.
  if (!cutover || cutover.supersedesMigrationId) {
    return 'none'
  }
  const isRegistered = async (id: string): Promise<boolean> =>
    (await listEnvironments(args.userDataPath)).some((entry) => entry.id === id)
  const environment = (await listEnvironments(args.userDataPath)).find(
    (entry) => entry.id === cutover.destinationEnvironmentId
  )
  if (!environment) {
    await releaseUndeployedMigrationFence({ ...args, isDestinationRegistered: isRegistered })
    return 'none'
  }
  const context = { ...args, destination: args.destinationFor(environment) }
  return abortMantadMigrationCutover(context, cutover.migrationId, async (aborted) => {
    await closeMantadManagedTunnel(environment.id).catch(() => undefined)
    await removeManagedMantadEnvironment(args.userDataPath, environment.id)
    await releaseMantadMigrationFence(context, aborted)
  })
}
