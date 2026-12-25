import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '../ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useMountedRef } from '@/hooks/useMountedRef'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

function showCopyError(error: unknown): void {
  console.warn('Could not copy the Manta sign-in link:', error)
  toast.error(
    translate('auto.components.MantaSignInProgress.copyFailed', 'Could not copy the link.')
  )
}

export function cancelMantaSignIn(): void {
  void window.api.mantaProfiles.cancelSignIn().catch(() => {})
}

export function MantaSignInButton({
  children,
  disabled,
  onConnected,
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'onClick' | 'type'> & {
  onConnected?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const connect = appStoreActions.connectCurrentMantaProfile
  const signingIn = useAppStoreKey('mantaProfileSignInProgress', (mantaProfileSignInProgress) =>
    Boolean(mantaProfileSignInProgress)
  )
  const mountedRef = useMountedRef()
  return (
    <Button
      {...props}
      type="button"
      disabled={disabled || signingIn}
      onClick={() => {
        void connect().then((result) => {
          if (mountedRef.current && result?.status === 'connected') {
            onConnected?.()
          }
        })
      }}
    >
      {signingIn ? (
        <>
          <Loader2 className="animate-spin" />
          {t('auto.components.MantaSignInProgress.signingIn', 'Signing in…')}
        </>
      ) : (
        children
      )}
    </Button>
  )
}

export function MantaSignInWaitNotice({
  className,
  cancelLabel
}: {
  className?: string
  cancelLabel?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const link = useAppStoreKey(
    'mantaProfileSignInProgress',
    (mantaProfileSignInProgress) => mantaProfileSignInProgress?.link
  )
  if (!link) {
    return null
  }
  return (
    <div
      role="status"
      className={cn(
        'flex flex-wrap items-center gap-x-0.5 text-xs text-muted-foreground',
        className
      )}
    >
      <span className="pr-2">
        {t('auto.components.MantaSignInProgress.waiting', 'Waiting for sign-in in your browser')}
      </span>
      <span aria-hidden>·</span>
      <CopyTextButton
        variant="link"
        showLabel
        text={link}
        label={t('auto.components.MantaSignInProgress.copyLink', 'Copy sign-in link')}
        onCopyError={showCopyError}
      />
      <span aria-hidden>·</span>
      <Button type="button" variant="link" size="xs" onClick={cancelMantaSignIn}>
        {cancelLabel ?? t('auto.components.MantaSignInProgress.cancel', 'Cancel')}
      </Button>
    </div>
  )
}
