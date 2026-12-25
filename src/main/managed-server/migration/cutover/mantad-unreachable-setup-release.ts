/** Release conversion setups stranded before staging by refused SSH forwarding. Stop any activated slot, unregister, then use undeployed-fence release; source rows remain intact for retry. */
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { removeManagedMantadEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-managed-mantad-store'
import { findMantadMigrationSourceCutoverForTarget } from '../../../persistence/migrating-mantad-catalog/cutover-journals/mantad-migration-cutover-journal'
import { releaseUndeployedMigrationFence } from '../../../ssh/migration-source/mantad-migration-source-fence'
import { closeMantadManagedTunnel } from '../../lifecycle/mantad-managed-tunnel'
import type { SshTargetMantadClaims } from '../../../ssh/targets/ssh-target-mantad-claims'
import { withMantadActivationLock } from '../../activation/mantad-activation-lock'
import { withDeactivatedVersionCommitted } from '../../activation/mantad-activation-record'
import {
  readMantadActivationRecord,
  writeMantadActivationRecord
} from '../../activation/mantad-activation-record-store'
import { managedMantadSlot } from '../../lifecycle/mantad-managed-runtime-context'
import { resolveMantadRemoteContext } from '../../install/mantad-remote-context'
import { mantadStopFreedTheHost } from '../../install/mantad-remote-process-control'
import { mantadSlotDir, stopMantadSlot } from '../../activation/mantad-recovery-slot'

import {
  getSshConnectionManager,
  getSshTargetRegistryStore
} from '../../../ssh/targets/ssh-target-registry'
import { errorMessage } from '../../../../shared/errors/error-message'

export async function releaseUnreachableMantadSetup(args: {
  userDataPath: string
  claims: SshTargetMantadClaims
  targetId: string
  signal?: AbortSignal
}): Promise<void> {
  const cutover = findMantadMigrationSourceCutoverForTarget(args.userDataPath, args.targetId)
  // Staged/committed destinations require their own evidence before release.
  if (cutover?.phase !== 'source-fenced') {
    return
  }
  const environmentId = cutover.destinationEnvironmentId
  await closeMantadManagedTunnel(environmentId).catch(() => undefined)
  await stopStrandedMantad(args.targetId, args.signal).catch((error: unknown) => {
    console.warn(`[mantad] Could not stop the unreachable setup's server: ${errorMessage(error)}`)
  })
  const isRegistered = async (id: string): Promise<boolean> =>
    (await listEnvironments(args.userDataPath)).some((entry) => entry.id === id)
  // Unregister first so an interrupted release leaves a recoverable undeployed fence.
  if (await isRegistered(environmentId)) {
    await removeManagedMantadEnvironment(args.userDataPath, environmentId)
  }
  await releaseUndeployedMigrationFence({
    userDataPath: args.userDataPath,
    claims: args.claims,
    targetId: args.targetId,
    isDestinationRegistered: isRegistered,
    signal: args.signal
  })
}

/** Clear active only after proven slot exit; daemon terminals may outlive it. */
async function stopStrandedMantad(targetId: string, signal?: AbortSignal): Promise<void> {
  const target = getSshTargetRegistryStore()?.getTarget(targetId)
  const connectionManager = getSshConnectionManager()
  if (!target || !connectionManager) {
    return
  }
  const context = await resolveMantadRemoteContext(
    target,
    await connectionManager.connect(target),
    signal
  )
  if (!context.activationRecord.active) {
    return
  }
  // Port is irrelevant because this recovery never launches a slot.
  const slot = managedMantadSlot(context, 0, signal)
  await withMantadActivationLock(
    slot,
    async () => {
      const record = await readMantadActivationRecord(slot)
      if (!record.active) {
        return
      }
      const stopped = await stopMantadSlot(slot, mantadSlotDir(slot, record.active), false)
      if (mantadStopFreedTheHost(stopped)) {
        await writeMantadActivationRecord(slot, withDeactivatedVersionCommitted(record))
      }
    },
    () => undefined
  )
}
