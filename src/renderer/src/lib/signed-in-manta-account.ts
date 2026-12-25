import { useAppStore } from '@/store'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'

/** The Manta account this window is signed in as; null signed out. */
export function signedInMantaAccount(): string | null {
  return useAppStore.getState().mantaProfileAuthStatus?.cloud?.userId ?? null
}

/**
 * Whose connector a host's reads are as, for keeping one account's answer from another's: this
 * window's own account for its own host; a paired server keeps its own account, so its id stands in.
 */
export function hostConnectorAccount(hostId: ExecutionHostId): string | null {
  return hostId === LOCAL_EXECUTION_HOST_ID ? signedInMantaAccount() : hostId
}

/** `hostConnectorAccount`, re-rendering when it changes. */
export function useHostConnectorAccount(hostId: ExecutionHostId | undefined): string | null {
  const own = useAppStoreKey('mantaProfileAuthStatus', (status) => status?.cloud?.userId ?? null)
  return hostId === undefined || hostId === LOCAL_EXECUTION_HOST_ID ? own : hostId
}

let counted: { account: string | null; changes: number } | null = null

/** How often this window signed in, out, or in as someone else since the first call. */
export function mantaAccountChanges(): number {
  if (!counted) {
    counted = { account: signedInMantaAccount(), changes: 0 }
    subscribeAppStoreKeys(['mantaProfileAuthStatus'], mantaAccountChanges)
  }
  const account = signedInMantaAccount()
  if (account !== counted.account) {
    counted = { account, changes: counted.changes + 1 }
  }
  return counted.changes
}
