import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type {
  MantadManagedConversionResult,
  MantadManagedPendingMigrationRow
} from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import { listPendingManagedMantadMigrations } from '../../../managed-server/lifecycle/mantad-managed-migration-status'
import { convertSshTargetToManagedMantad } from '../../../managed-server/lifecycle/mantad-runtime-conversion'
import { conversionCollaborators } from '../../../managed-server/lifecycle/mantad-runtime-conversion-wiring'
import { requiredString } from './mantad-runtime-lifecycle-handlers'

export function registerMantadRuntimeConversionHandlers(
  getUserDataPath: () => string,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(
    'runtimeEnvironments:convertSshHostToManagedMantad',
    (
      _event,
      args: { sshTargetId: string; name: string }
    ): Promise<MantadManagedConversionResult> => {
      return convertSshTargetToManagedMantad(getUserDataPath(), {
        sshTargetId: requiredString(args?.sshTargetId, 'SSH target'),
        name: requiredString(args?.name, 'Server name'),
        ...conversionCollaborators()
      })
    }
  )
  ipc.handle(
    'runtimeEnvironments:listPendingMantadMigrations',
    (): MantadManagedPendingMigrationRow[] => listPendingManagedMantadMigrations(getUserDataPath())
  )
}
