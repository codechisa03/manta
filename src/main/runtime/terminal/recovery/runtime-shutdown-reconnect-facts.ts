import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getSshConnectionManager } from '../../../ssh/targets/ssh-target-registry'
import { getSshHostServerStatus } from '../../../ssh/host-server/ssh-host-server-status'
import { allowsDirectSshRelay } from '../../../../shared/remote-runtime/ssh/managed-mantad-ssh-owner'
import type { SshConnectionStatus } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { visibleSessionHostIds } from '../../../persistence/migrating-mantad-catalog/retained-source/mantad-retained-source-session'
import { hasPendingInitialMantadMigrationForTarget } from '../../../persistence/migrating-mantad-catalog/cutover-journals/mantad-migration-cutover-journal'
import { appUserDataPath } from '../../../persistence/migrating-mantad-catalog/source/catalog/mantad-source-visibility'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import {
  deriveShutdownReconnectFacts,
  type ShutdownReconnectFacts
} from './shutdown-reconnect-facts'

export type ShutdownReconnectFactsHost = {
  store: RuntimeStore | null
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  isPtyKnownExited(ptyId: string): boolean
}

export function readShutdownReconnectFacts(
  host: ShutdownReconnectFactsHost,
  session: WorkspaceSessionState,
  partition: ExecutionHostId
): ShutdownReconnectFacts {
  const { store } = host
  const sshTargets = store?.getSshTargets?.() ?? []
  const sshTargetsById = new Map(sshTargets.map((target) => [target.id, target]))
  const sshStatusByTargetId = new Map<string, SshConnectionStatus>()
  for (const [id, state] of getSshConnectionManager()?.getAllStates() ?? []) {
    const target = sshTargetsById.get(id)
    const managedStatus = getSshHostServerStatus(id)
    // Managed-mantad and fenced targets own connectivity through their runtime tunnel unless an interrupted migration still needs recovery (#71865).
    if (
      ((target && !allowsDirectSshRelay(target)) ||
        managedStatus?.kind === 'managed' ||
        managedStatus?.kind === 'setting-up') &&
      !hasPendingInitialMantadMigrationForTarget(appUserDataPath(), id)
    ) {
      continue
    }
    sshStatusByTargetId.set(id, state.status)
  }
  return deriveShutdownReconnectFacts(session, {
    isLiveLocalPty: (ptyId) => {
      const pty = host.getPty(ptyId)
      return pty?.connected === true && pty.connectionId === null
    },
    isKnownExited: (ptyId) => host.isPtyKnownExited(ptyId),
    sshStatusByTargetId,
    // The connection list is global: relay sessions in every visible partition name its targets.
    otherPartitions: () => {
      const hostIds = store?.getWorkspaceSessionHostIds?.() ?? []
      const visibleHostIds =
        sshTargets.length > 0
          ? visibleSessionHostIds({ getSshTargets: () => sshTargets }, hostIds)
          : hostIds
      return visibleHostIds.flatMap((hostId) => {
        const other = hostId === partition ? null : store?.getWorkspaceSession?.(hostId)
        return other ? [other] : []
      })
    }
  })
}
