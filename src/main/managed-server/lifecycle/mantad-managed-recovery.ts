import { redactRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { MantadManagedRecoveryResult } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import { recoverInterruptedMantadActivation } from '../activation/mantad-activation-recovery'
import { managedMantadSlot, resolveLinkedMantadContext } from './mantad-managed-runtime-context'

import { refreshMaintainedMantadPairing } from './mantad-maintenance-pairing-refresh'
import type { LifecycleArgs } from './mantad-managed-lifecycle'
import { withManagedMantadLifecycle, followLaunchedServerPort } from './mantad-managed-lifecycle'

export async function recoverManagedMantadEnvironment(
  userDataPath: string,
  args: LifecycleArgs & { acceptChangedState?: boolean }
): Promise<MantadManagedRecoveryResult> {
  return await withManagedMantadLifecycle(
    userDataPath,
    args.selector,
    async ({ environment, deployment }) => {
      const context = await resolveLinkedMantadContext(environment, deployment, args.signal)
      const result = await recoverInterruptedMantadActivation({
        ...managedMantadSlot(context, deployment.remotePort, args.signal),
        acceptChangedState: args.acceptChangedState === true
      })
      if (result.outcome !== 'recovered') {
        return result
      }
      const updated = result.readiness
        ? await refreshMaintainedMantadPairing(userDataPath, environment.id, result.readiness)
        : environment
      if (result.activeVersion) {
        await followLaunchedServerPort(userDataPath, environment.id)
      }
      return {
        outcome: 'recovered',
        resolution: result.resolution,
        activeVersion: result.activeVersion,
        environment: redactRuntimeEnvironment(updated)
      }
    }
  )
}
