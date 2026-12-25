import type { getLocalPtyProvider } from '../../providers/pty/registry'
import type { MantaRuntimeService } from '../../runtime/manta-runtime'
import type { MantadFeatureReadiness } from '../../runtime/rpc/startup/mantad-readiness'
import { placeUnshownLiveTerminalsBestEffort } from '../../runtime/terminal/adoption/unshown-live-terminal-placement'
import type { createMantadStartupTiming } from '../diagnostics/mantad-startup-timing'

/** Restored orchestration authority, the legacy terminal reconcile and unshown placement, in order. */
export async function restoreMantadTerminalAuthority(
  runtime: MantaRuntimeService,
  timed: ReturnType<typeof createMantadStartupTiming>['time'],
  readiness: MantadFeatureReadiness,
  localProvider: typeof getLocalPtyProvider
): Promise<void> {
  await timed('orchestration', () => runtime.refreshRestoredOrchestrationAuthority())
  readiness.open('orchestration')
  // Terminal inventory stays on the critical path: no latch, every client needs it at connect.
  await timed('reconcile-terminals', () => runtime.reconcileLegacyWorkerTerminals())
  // Off the critical path: it waits for chat continuations and reports what they left.
  void runtime.reportWorkerStopsAcrossRestartOnce()

  await placeUnshownLiveTerminalsBestEffort(runtime)

  readiness.open('unshownPlacement')
  runtime.agentTransitions.seedRestoredRows()
  void runtime.sidebarFacts?.reconcileSortStampTiers(localProvider())
}
