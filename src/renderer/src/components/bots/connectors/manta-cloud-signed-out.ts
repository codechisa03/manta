// Whether a bot's Manta Cloud features wait on this window's Manta sign-in.
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotHostConnectorStatus } from '@/lib/bot-catalog'
import { mantaCloudNeedsSignIn } from '../../../../../shared/bots/hosts/host-manta-sign-in'
import type { MantaProfileAuthStatus } from '../../../../../shared/manta-profiles/manta-profiles'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

function signedOut(status: MantaProfileAuthStatus | null): boolean {
  return status?.state === 'local' || status?.state === 'reconnect-required'
}

/** `useMantaCloudSignedOut` for code outside React. */
export function readMantaCloudSignedOut(hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID): boolean {
  return (
    hostId === LOCAL_EXECUTION_HOST_ID && signedOut(useAppStore.getState().mantaProfileAuthStatus)
  )
}

/**
 * Whether Manta Cloud features of `hostId`'s bots wait on this window's sign-in. Only this computer's:
 * Sign in here signs in this desktop, never a paired server.
 */
export function useMantaCloudSignedOut(hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID): boolean {
  return useAppStoreKey(
    'mantaProfileAuthStatus',
    (mantaProfileAuthStatus) =>
      hostId === LOCAL_EXECUTION_HOST_ID && signedOut(mantaProfileAuthStatus)
  )
}

/**
 * Whether this computer's bots wait on its Manta sign-in: signed out, or signed in with a sign-in Manta
 * Cloud refuses (its bots.list connector status), which only signing in again fixes.
 */
export function useMantaCloudNeedsSignIn(): boolean {
  const signedOut = useMantaCloudSignedOut(LOCAL_EXECUTION_HOST_ID)
  const connector = useBotHostConnectorStatus(LOCAL_EXECUTION_HOST_ID)
  return signedOut || mantaCloudNeedsSignIn(connector)
}
