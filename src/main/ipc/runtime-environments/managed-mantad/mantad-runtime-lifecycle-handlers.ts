import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { MantadManagedRuntimeStatus } from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import { createManagedMantadEnvironment } from '../../../managed-server/lifecycle/mantad-runtime-deployment'
import { getManagedMantadRuntimeStatus } from '../../../managed-server/lifecycle/mantad-runtime-status'

export function registerMantadRuntimeLifecycleHandlers(
  options: {
    getUserDataPath: () => string
  },
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(
    'runtimeEnvironments:deployMantad',
    async (_event, args: { name: string; sshTargetId: string; force?: boolean }) =>
      createManagedMantadEnvironment(options.getUserDataPath(), {
        name: requiredString(args?.name, 'Server name'),
        sshTargetId: requiredString(args?.sshTargetId, 'SSH target'),
        force: args?.force === true
      })
  )
  ipc.handle(
    'runtimeEnvironments:getMantadStatus',
    (
      _event,
      args: { selector: string; terminalCensus?: false }
    ): Promise<MantadManagedRuntimeStatus> =>
      getManagedMantadRuntimeStatus(
        options.getUserDataPath(),
        requiredString(args?.selector, 'Server'),
        undefined,
        args?.terminalCensus === false ? { terminalCensus: false } : {}
      )
  )
}

export function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} is required.`)
  }
  return value.trim()
}
