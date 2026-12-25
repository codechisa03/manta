import { ipcMain } from 'electron'
/** IPC for a host an older build changed after conversion: move its newer projects, or keep the server's. */
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type {
  MantadDeltaMovePreview,
  MantadDeltaMoveResult
} from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { requireManagedMantadInfrastructure } from '../../../managed-server/lifecycle/mantad-managed-runtime-context'
import { ensureMantadManagedTunnel } from '../../../managed-server/lifecycle/mantad-managed-tunnel'
import {
  keepMantadServerVersion,
  runMantadDeltaMove
} from '../../../managed-server/migration/cutover/mantad-migration-delta-move'
import { planMantadDeltaMove } from '../../../managed-server/migration/cutover/mantad-migration-delta-plan'
import { censusHostRelayTerminalsFor } from '../../../ssh/legacy-relay/endpoints/ssh-host-relay-census-for-target'
import {
  mantadMigrationDestinationFor,
  mantadServerAutomationEnablerFor
} from '../../../managed-server/lifecycle/mantad-runtime-conversion-wiring'
import { enableMovedMantadAutomationsForTarget } from '../../../persistence/migrating-mantad-catalog/retained-source/mantad-migration-moved-automations'
import { requiredString } from './mantad-runtime-lifecycle-handlers'
import { publishResolvedChangedHostStatus } from './runtime-environment-managed-tunnel'
import { runTargetLifecycle } from '../../../ssh/targets/ssh-target-lifecycle-queue'

export function registerMantadDeltaMoveHandlers(
  getUserDataPath: () => string,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(
    'runtimeEnvironments:previewMantadDeltaMove',
    (_event, args: { sshTargetId: string }): MantadDeltaMovePreview => {
      const { store, target } = requireChangedHost(args)
      const plan = planMantadDeltaMove(getUserDataPath(), store, target)
      const { sshTargetId, environmentId, added, notReflected, blockers } = plan
      return { sshTargetId, environmentId, added, notReflected, blockers }
    }
  )
  ipc.handle(
    'runtimeEnvironments:moveMantadDelta',
    async (_event, args: { sshTargetId: string }): Promise<MantadDeltaMoveResult> => {
      const userDataPath = getUserDataPath()
      const { store, claims, target } = requireChangedHost(args)
      const environment = (await listEnvironments(userDataPath)).find(
        (entry) => entry.id === target.mantadFence?.environmentId
      )
      if (!environment) {
        throw new Error('This host’s Manta server is no longer registered.')
      }
      const result = await runMantadDeltaMove({
        userDataPath,
        store,
        claims,
        target,
        environment,
        connectDestination: async () =>
          mantadMigrationDestinationFor(
            await ensureMantadManagedTunnel(userDataPath, environment.id)
          ),
        censusHost: censusHostRelayTerminalsFor(target),
        runTargetLifecycle
      })
      if (result.outcome === 'moved') {
        // Tunnel repair may have re-paired the server; read its current credentials.
        const paired = (await listEnvironments(userDataPath)).find(
          (entry) => entry.id === environment.id
        )
        const automationsLeftDisabled = await enableMovedMantadAutomationsForTarget(
          userDataPath,
          target.id,
          mantadServerAutomationEnablerFor(paired ?? environment)
        ).catch((error: unknown) => {
          console.warn('[ssh] Could not re-enable moved automations:', error)
          return 0
        })
        publishResolvedChangedHostStatus(target, environment.id, automationsLeftDisabled)
      }
      return result
    }
  )
  ipc.handle(
    'runtimeEnvironments:keepMantadServerVersion',
    async (_event, args: { sshTargetId: string }): Promise<void> => {
      const { store, claims, target, environmentId } = requireChangedHost(args)
      await runTargetLifecycle(target.id, () =>
        keepMantadServerVersion({ userDataPath: getUserDataPath(), store, claims, target })
      )
      publishResolvedChangedHostStatus(target, environmentId)
    }
  )
}

function requireChangedHost(args: { sshTargetId: string } | undefined) {
  const sshTargetId = requiredString(args?.sshTargetId, 'SSH target')
  const { targetStore, claims } = requireManagedMantadInfrastructure()
  const store = targetStore.getMantadMigrationSource()
  const target = store.getSshTarget(sshTargetId)
  if (!target?.mantadFence?.sourceChangedAt) {
    throw new Error('This SSH host has no changes from an older Manta to resolve.')
  }
  return { store, claims, target, environmentId: target.mantadFence.environmentId }
}
