import { getMantaPushGatewayUrl } from '../../manta-profiles/cloud-auth/profile-cloud-auth-config'
import type { MantaRuntimeService } from '../../runtime/manta-runtime'
import type { MantaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { mainProcessState as state } from '../main-process-state'
import { errorMessage } from '../../../shared/errors/error-message'

// Push authenticates by host keypair, so accountless hosts must register phones too; shared startup state supplies the runtime in both modes.
export function startDesktopPushService(runtimeRpc: MantaRuntimeRpcServer): void {
  const runtime: MantaRuntimeService | null = state.core.runtime
  if (!runtime) {
    console.warn('[push] Background push startup skipped: runtime not started')
    return
  }
  void Promise.all([
    import('../../runtime/push/desktop-push-service'),
    import('../../notifications/execution-host-push-coverage')
  ])
    .then(([{ DesktopPushService }, { executionHostPushCoverage }]) => {
      if (state.isQuitting || state.core.runtime !== runtime) {
        return
      }
      const pushService = DesktopPushService.create({
        runtime,
        runtimeRpc,
        gatewayUrl: getMantaPushGatewayUrl(),
        coverage: executionHostPushCoverage
      })
      pushService?.start()
      state.core.desktopPushService = pushService
    })
    .catch((error) => {
      console.warn('[push] Background push startup unavailable:', errorMessage(error))
    })
}
