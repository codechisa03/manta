import { ModalBoundary } from '@/app-shell/root-surfaces/app-root-surface-boundaries'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const MantaYamlTrustDialog = lazy(() => import('./MantaYamlTrustDialog'))

/** Mounted at the app root so trust prompts work from Settings and toasts when the sidebar is unmounted. */
export function MantaYamlTrustDialogHost(): React.JSX.Element | null {
  const open = useAppStoreKey(
    'activeModal',
    (activeModal) => activeModal === 'confirm-manta-yaml-hooks'
  )
  return open ? (
    <ModalBoundary boundaryId="modal.manta-yaml-trust" resetKey>
      <MantaYamlTrustDialog />
    </ModalBoundary>
  ) : null
}
