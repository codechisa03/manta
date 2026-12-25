/** Managed mantad servers over SSH; desktop-only, so web clients leave it undefined. */
import { ipcRenderer } from 'electron'
import type {
  MantadDeltaMovePreview,
  MantadDeltaMoveResult,
  MantadManagedCancelStopResult,
  MantadManagedConversionResult,
  MantadManagedDeployResult,
  MantadManagedForgetResult,
  MantadManagedPastLiveTerminals,
  MantadManagedPendingMigrationRow,
  MantadManagedRecoveryResult,
  MantadManagedRestartResult,
  MantadManagedStaleLockReclaimRequest,
  MantadManagedStaleLockReclaimResult,
  MantadManagedRollbackResult,
  MantadManagedRuntimeStatus,
  MantadManagedStopResult
} from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import type { PublicKnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type {
  RuntimeSshAccessLinkRequest,
  RuntimeSshAccessUnlinkRequest
} from '../../../shared/remote-runtime/host-catalog/runtime-ssh-access'

export type ManagedMantadPreloadApi = {
  deploy: (args: {
    name: string
    sshTargetId: string
    force?: boolean
  }) => Promise<MantadManagedDeployResult>
  /** `terminalCensus: false` skips asking the host for its terminal count. */
  getStatus: (args: {
    selector: string
    terminalCensus?: false
  }) => Promise<MantadManagedRuntimeStatus>
  update: (args: {
    selector: string
    force?: boolean
    pastLiveTerminals?: MantadManagedPastLiveTerminals
  }) => Promise<MantadManagedDeployResult>
  rollback: (args: { selector: string }) => Promise<MantadManagedRollbackResult>
  recover: (args: {
    selector: string
    /** Restore the snapshot over state a rejected build changed; see MANTAD_RECOVERY_CHANGED_STATE_CODE. */
    acceptChangedState?: boolean
  }) => Promise<MantadManagedRecoveryResult>
  /** Restarts from this client's SSH session; refused while terminals run. */
  restart: (args: { selector: string }) => Promise<MantadManagedRestartResult>
  /** Without `yes`, only reports whether the host's instance lock may be cleared. */
  reclaimStaleLock: (
    args: { selector: string } & MantadManagedStaleLockReclaimRequest
  ) => Promise<MantadManagedStaleLockReclaimResult>
  stop: (args: { selector: string }) => Promise<MantadManagedStopResult>
  cancelStop: (args: { selector: string }) => Promise<MantadManagedCancelStopResult>
  forget: (args: { selector: string }) => Promise<MantadManagedForgetResult>
  linkSshAccess: (args: RuntimeSshAccessLinkRequest) => Promise<PublicKnownRuntimeEnvironment>
  unlinkSshAccess: (args: RuntimeSshAccessUnlinkRequest) => Promise<PublicKnownRuntimeEnvironment>
  convertSshHost: (args: {
    sshTargetId: string
    name: string
  }) => Promise<MantadManagedConversionResult>
  listPendingMigrations: () => Promise<MantadManagedPendingMigrationRow[]>
  previewDeltaMove: (args: { sshTargetId: string }) => Promise<MantadDeltaMovePreview>
  moveDelta: (args: { sshTargetId: string }) => Promise<MantadDeltaMoveResult>
  keepServerVersion: (args: { sshTargetId: string }) => Promise<void>
  /** "Move anyway": the next connect leaves what can't move on this desktop. */
  allowMoveLeavingBehind: (args: { sshTargetId: string }) => Promise<void>
}

export const managedMantadApi: ManagedMantadPreloadApi = {
  deploy: (args) => ipcRenderer.invoke('runtimeEnvironments:deployMantad', args),
  getStatus: (args) => ipcRenderer.invoke('runtimeEnvironments:getMantadStatus', args),
  update: (args) => ipcRenderer.invoke('runtimeEnvironments:updateMantad', args),
  rollback: (args) => ipcRenderer.invoke('runtimeEnvironments:rollbackMantad', args),
  recover: (args) => ipcRenderer.invoke('runtimeEnvironments:recoverMantad', args),
  restart: (args) => ipcRenderer.invoke('runtimeEnvironments:restartMantad', args),
  reclaimStaleLock: (args) => ipcRenderer.invoke('runtimeEnvironments:reclaimMantadStaleLock', args),
  stop: (args) => ipcRenderer.invoke('runtimeEnvironments:stopMantad', args),
  cancelStop: (args) => ipcRenderer.invoke('runtimeEnvironments:cancelMantadStop', args),
  forget: (args) => ipcRenderer.invoke('runtimeEnvironments:forgetMantad', args),
  linkSshAccess: (args) => ipcRenderer.invoke('runtimeEnvironments:linkSshAccess', args),
  unlinkSshAccess: (args) => ipcRenderer.invoke('runtimeEnvironments:unlinkSshAccess', args),
  convertSshHost: (args) =>
    ipcRenderer.invoke('runtimeEnvironments:convertSshHostToManagedMantad', args),
  listPendingMigrations: () => ipcRenderer.invoke('runtimeEnvironments:listPendingMantadMigrations'),
  previewDeltaMove: (args) => ipcRenderer.invoke('runtimeEnvironments:previewMantadDeltaMove', args),
  moveDelta: (args) => ipcRenderer.invoke('runtimeEnvironments:moveMantadDelta', args),
  keepServerVersion: (args) =>
    ipcRenderer.invoke('runtimeEnvironments:keepMantadServerVersion', args),
  allowMoveLeavingBehind: (args) =>
    ipcRenderer.invoke('runtimeEnvironments:allowMantadMoveLeavingBehind', args)
}
