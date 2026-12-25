import type { MantadManagedStopRequest } from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'
import { errorMessage } from '../../../../shared/errors/error-message'
import { persistMantadDaemonRetirementRecord } from './mantad-completed-stop-receipt'
import type { MantadDaemonRetirement } from '../../daemon/mantad-daemon-retirement'
import { stopMantadAutomationScheduler } from '../../host-runtime/mantad-automations'
import { holdMantadTerminalAdmissionUntilExit } from './mantad-stop-terminal-admission'
import { markHostShuttingDown } from '../../../startup/quit/host-shutdown-state'

// Keep daemon imports lazy so entry loading cannot initialize native code.
async function retireLazily(signal?: AbortSignal): Promise<MantadDaemonRetirement> {
  const { retireMantadDaemonIfIdle } = await import('../../daemon/mantad-daemon-retirement')
  return retireMantadDaemonIfIdle(signal ? { signal } : {})
}

/** Record managed-stop outcomes without vetoing the stop. */
export async function prepareMantadManagedStop(
  request: MantadManagedStopRequest,
  retire: (signal?: AbortSignal) => Promise<MantadDaemonRetirement> = retireLazily,
  stopAutomations: () => void = stopMantadAutomationScheduler,
  holdTerminalAdmission: () => void = holdMantadTerminalAdmissionUntilExit,
  signal?: AbortSignal
): Promise<void> {
  // Shutting down from here, before the drain, so nothing gated on it starts during retirement.
  markHostShuttingDown()
  // Fence spawns before potentially slow daemon retirement.
  holdTerminalAdmission()
  // Stop dispatch before census so new runs cannot race shutdown.
  stopAutomations()
  if (!request.retireIdleDaemon || signal?.aborted) {
    return
  }
  const outcome = await retire(signal).catch((error: unknown): MantadDaemonRetirement => ({
    retirement: 'unverifiable',
    liveSessions: null,
    reason: `Retirement failed: ${errorMessage(error)}`
  }))
  // Late completion after the bounded prepare budget elapsed must not write stale receipts.
  if (signal?.aborted) {
    return
  }
  try {
    persistMantadDaemonRetirementRecord(request, outcome)
  } catch (error) {
    // Missing retirement records remain unverifiable to the completion reader.
    console.error('[mantad] could not record daemon retirement:', error)
  }
}
