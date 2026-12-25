import { useEffect } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function useManagedAuthStatus() {
  const authStatus = useAppStoreKey('mantaProfileAuthStatus')
  const authStatusError = useAppStoreKey('mantaProfileAuthStatusError')
  const retrying = useAppStoreKey('mantaProfileAuthStatusLoading')

  useEffect(() => {
    if (authStatus === null && !authStatusError) {
      void appStoreActions.fetchMantaProfileAuthStatus('initial')
    }
  }, [authStatus, authStatusError])

  return {
    authStatus,
    authStatusError,
    retrying,
    retry: () => {
      void appStoreActions.fetchMantaProfileAuthStatus('retry')
    }
  }
}
