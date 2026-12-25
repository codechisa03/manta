// Pre-stop census can go stale; only fenced idle-daemon retirement proves snapshot replacement safe.
import {
  readRemoteMantadManagedStopTarget,
  type MantadManagedStopTarget
} from './mantad-managed-remote-stop'
import { settleMantadDecommissionStop } from './mantad-decommission-stop'
import type { MantadSlotOptions } from '../activation/mantad-recovery-slot'
import type { MantadManagedStopRequest } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'

type MantadRollbackBarrier =
  | { state: 'retired' }
  | { state: 'withdrawn'; reason: string }
  /** Stop underway or unconfirmed; retain the fence. */
  | { state: 'unsettled'; reason: string }
  /** Exit without proof of idle terminals requires restarting the incumbent. */
  | { state: 'unproven'; reason: string }

export async function readMantadRollbackBarrierTarget(
  options: MantadSlotOptions,
  version: string
): Promise<MantadManagedStopTarget> {
  const target = await readRemoteMantadManagedStopTarget(options, version)
  return target.state === 'ready'
    ? target
    : {
        ...target,
        code: 'mantad_rollback_terminal_barrier_unavailable',
        reason:
          `${target.reason} A rollback needs mantad to prove no terminal runs at its stop; ` +
          'nothing was changed.'
      }
}

export async function stopIncumbentBehindTerminalBarrier(
  options: MantadSlotOptions,
  request: MantadManagedStopRequest,
  stillFenced: () => boolean
): Promise<MantadRollbackBarrier> {
  const settlement = await settleMantadDecommissionStop(options, request, stillFenced)
  if (settlement.state === 'withdrawn' || settlement.state === 'unsettled') {
    return { state: settlement.state, reason: settlement.reason }
  }
  if (settlement.retirement === 'retired') {
    return { state: 'retired' }
  }
  return {
    state: 'unproven',
    reason:
      `mantad ${request.version} stopped, but its terminal daemon reported ` +
      `${settlement.retirement} work at the stop, so the older snapshot was not restored.`
  }
}

type MantadRollbackBarrierRefusal = {
  outcome: 'refused' | 'failed'
  code: string
  reason: string
  retainFence: boolean
  restartIncumbent: boolean
}

/** Only retired daemons permit replacing current state with an older snapshot. */
export function rollbackBarrierRefusal(
  barrier: MantadRollbackBarrier
): MantadRollbackBarrierRefusal | null {
  switch (barrier.state) {
    case 'retired':
      return null
    case 'withdrawn':
      return {
        outcome: 'failed',
        code: 'mantad_rollback_stop_withdrawn',
        reason: barrier.reason,
        retainFence: false,
        restartIncumbent: false
      }
    case 'unsettled':
      return {
        outcome: 'failed',
        code: 'mantad_rollback_stop_incomplete',
        reason: `${barrier.reason} Nothing was restored.`,
        retainFence: true,
        restartIncumbent: false
      }
    case 'unproven':
      return {
        outcome: 'refused',
        code: 'mantad_rollback_terminals_at_stop',
        reason: barrier.reason,
        retainFence: false,
        restartIncumbent: true
      }
  }
}
