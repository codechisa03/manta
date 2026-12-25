import { ipcMain } from 'electron'
import { readMantadUpdateConsent } from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { registerManagedServerActions } from '../../../runtime/hosts/management/managed-server-actions-registry'
import {
  createManagedMantadActions,
  reclaimManagedMantadStaleLock,
  restartManagedMantad,
  type ManagedMantadActionOptions
} from './managed-mantad-actions'
import { requiredString } from './mantad-runtime-lifecycle-handlers'

export function registerMantadRuntimeMaintenanceHandlers(
  options: ManagedMantadActionOptions,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const actions = createManagedMantadActions(options)
  // CLI runtime RPC uses these same managedServer actions.
  registerManagedServerActions(actions)
  ipc.handle(
    'runtimeEnvironments:updateMantad',
    async (
      _event,
      args: {
        selector: string
        force?: boolean
        pastLiveTerminals?: unknown
      }
    ) => {
      return actions.update(
        requiredString(args?.selector, 'Server'),
        args?.force === true,
        readMantadUpdateConsent(args?.pastLiveTerminals)
      )
    }
  )
  ipc.handle('runtimeEnvironments:rollbackMantad', async (_event, args: { selector: string }) =>
    actions.rollback(requiredString(args?.selector, 'Server'))
  )
  ipc.handle(
    'runtimeEnvironments:recoverMantad',
    async (_event, args: { selector: string; acceptChangedState?: boolean }) =>
      actions.recover(requiredString(args?.selector, 'Server'), args?.acceptChangedState === true)
  )
  ipc.handle('runtimeEnvironments:restartMantad', async (_event, args: { selector: string }) =>
    restartManagedMantad(options, requiredString(args?.selector, 'Server'))
  )
  ipc.handle(
    'runtimeEnvironments:reclaimMantadStaleLock',
    async (_event, args: { selector: string; yes?: boolean; expectNonce?: string }) =>
      reclaimManagedMantadStaleLock(
        options,
        requiredString(args?.selector, 'Server'),
        // A confirmation without the checked record's nonce could clear a lock written since.
        args?.yes === true
          ? { yes: true, expectNonce: requiredString(args.expectNonce, 'The checked lock') }
          : { yes: false }
      )
  )
  ipc.handle('runtimeEnvironments:stopMantad', async (_event, args: { selector: string }) =>
    actions.stop(requiredString(args?.selector, 'Server'))
  )
  ipc.handle('runtimeEnvironments:cancelMantadStop', async (_event, args: { selector: string }) =>
    actions.cancelStop(requiredString(args?.selector, 'Server'))
  )
  ipc.handle('runtimeEnvironments:forgetMantad', async (_event, args: { selector: string }) =>
    actions.forget(requiredString(args?.selector, 'Server'))
  )
}
