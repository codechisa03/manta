import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MantaRuntimeService } from '../manta-runtime'

/** Publish readiness without a renderer so status and session-tab inventory do not wait forever. */
export function publishHeadlessRuntimeGraph(
  runtime: Pick<MantaRuntimeService, 'syncWindowGraph'>,
  options?: { permanentHeadless?: boolean }
): void {
  runtime.syncWindowGraph(
    HEADLESS_RUNTIME_WINDOW_ID,
    { tabs: [], leaves: [] },
    {
      includeAgentSenders: false,
      ...(options?.permanentHeadless === false ? { permanentHeadless: false } : {})
    }
  )
}
