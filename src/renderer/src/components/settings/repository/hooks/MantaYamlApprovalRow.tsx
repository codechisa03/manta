import { useEffect, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { reviewMantaYamlApproval } from '@/runtime/repo-hooks/ensure-hooks-confirmed'
import { showMantaYamlReviewInspectionError } from '@/runtime/repo-hooks/hook-script-confirmation'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
import { appStoreActions } from '@/store/actions'
import { useMantaYamlApprovalState } from './use-manta-yaml-approval-state'

type MantaYamlApprovalRowProps = {
  repoId: string
  hostId: ExecutionHostId
  hasSharedScript?: boolean
  hasSharedSetup: boolean
  forceVisible?: boolean
}

export async function requestSettingsMantaYamlApproval(
  repoId: string,
  scriptKind: 'setup' | 'archive',
  hostId: ExecutionHostId,
  signal: AbortSignal,
  onSettled: () => void,
  getState: () => ReturnType<typeof useAppStore.getState> = useAppStore.getState
): Promise<void> {
  try {
    const result = await reviewMantaYamlApproval(
      getState,
      repoId,
      scriptKind,
      hostId,
      'settings',
      undefined,
      signal
    )
    if (
      !signal.aborted &&
      result.decision === 'skip' &&
      result.skipReason === 'inspection-failed'
    ) {
      showMantaYamlReviewInspectionError()
    }
  } catch (error) {
    if (!signal.aborted) {
      console.error('Failed to review manta.yaml approval:', error)
      showMantaYamlReviewInspectionError()
    }
  } finally {
    if (!signal.aborted) {
      onSettled()
    }
  }
}

export function MantaYamlApprovalRow({
  repoId,
  hostId,
  hasSharedScript = true,
  hasSharedSetup,
  forceVisible = false
}: MantaYamlApprovalRowProps): React.JSX.Element | null {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      abortRef.current?.abort()
      abortRef.current = null
    },
    []
  )
  const {
    isPairedHost,
    pairedTrustLoading,
    pairedTrustError,
    retryPairedTrust,
    isApproved,
    hasPartialApproval,
    refreshDesktopResidue
  } = useMantaYamlApprovalState(repoId, hostId)
  const clearMantaHookTrustForRepo = appStoreActions.clearMantaHookTrustForRepo

  if (!hasSharedScript && !isApproved && !hasPartialApproval) {
    return null
  }

  const title = t(
    'components.settings.RepositoryHooksSection.mantaYamlApprovalTitle',
    'manta.yaml scripts'
  )
  const description = t(
    'components.settings.RepositoryHooksSection.mantaYamlApprovalDescription',
    'Approve shared repository scripts to run without prompting.'
  )

  const handleApprove = (): void => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setPending(true)
    void requestSettingsMantaYamlApproval(
      repoId,
      hasSharedSetup ? 'setup' : 'archive',
      hostId,
      controller.signal,
      () => {
        if (abortRef.current === controller) {
          abortRef.current = null
          setPending(false)
        }
      }
    )
  }

  const handleRevoke = (): void => {
    if (!isPairedHost) {
      clearMantaHookTrustForRepo(repoId, hostId)
      return
    }
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setPending(true)
    void Promise.resolve(clearMantaHookTrustForRepo(repoId, hostId))
      .catch(() => null)
      .finally(() => {
        refreshDesktopResidue()
        if (abortRef.current === controller) {
          abortRef.current = null
          setPending(false)
        }
      })
  }

  return (
    <SearchableSetting
      title={title}
      description={description}
      className="py-4"
      forceVisible={forceVisible}
      keywords={searchKeywords(
        [
          ['auto.components.settings.repository.search.603c68b68c', 'manta.yaml'],
          ['components.settings.RepositoryHooksSection.keywordApprove', 'approve'],
          ['components.settings.RepositoryHooksSection.keywordApproval', 'approval'],
          ['components.settings.RepositoryHooksSection.keywordTrust', 'trust'],
          ['components.settings.RepositoryHooksSection.keywordRevoke', 'revoke'],
          [
            'auto.components.settings.repository.search.8655e3387b',
            'hooks',
            { aliases: ['scripts'] }
          ]
        ],
        t
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h5 className="text-sm font-semibold">{title}</h5>
            {pairedTrustLoading ? (
              <Badge variant="outline">
                {t('auto.components.settings.RepositoryHooksSection.673a7fd10e', 'Checking...')}
              </Badge>
            ) : pairedTrustError ? (
              <Badge variant="warning">
                {t(
                  'components.settings.RepositoryHooksSection.mantaYamlApprovalUnavailable',
                  'Server approval unavailable'
                )}
              </Badge>
            ) : isApproved ? (
              <Badge variant="success">
                {t('components.settings.RepositoryHooksSection.mantaYamlApproved', 'Approved')}
              </Badge>
            ) : hasPartialApproval ? (
              <Badge variant="warning">
                {t(
                  'components.settings.RepositoryHooksSection.mantaYamlPartiallyApproved',
                  'Partially approved'
                )}
              </Badge>
            ) : (
              <Badge variant="warning">
                {t(
                  'components.settings.RepositoryHooksSection.mantaYamlNeedsApproval',
                  'Needs approval'
                )}
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <div className="flex items-center gap-2">
          {(isApproved || hasPartialApproval) && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={pending || pairedTrustLoading}
              onClick={handleRevoke}
              aria-label={t(
                'components.settings.RepositoryHooksSection.revokeMantaYamlApprovalAria',
                'Revoke approval of manta.yaml scripts'
              )}
            >
              {t('components.settings.RepositoryHooksSection.revokeMantaYamlApproval', 'Revoke')}
            </Button>
          )}
          {pairedTrustError && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={pending}
              onClick={retryPairedTrust}
            >
              {t('common.retry', 'Retry')}
            </Button>
          )}
          {!pairedTrustError && !isApproved && hasSharedScript && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={pending || pairedTrustLoading}
              onClick={handleApprove}
              aria-label={t(
                'components.settings.RepositoryHooksSection.approveMantaYamlAria',
                'Approve manta.yaml scripts'
              )}
            >
              {t('components.settings.RepositoryHooksSection.approveMantaYaml', 'Approve')}
            </Button>
          )}
        </div>
      </div>
    </SearchableSetting>
  )
}
