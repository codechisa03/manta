// @protected-copy scope=file
import type { Translate } from '@/i18n/use-translate'
import { HOST_COPY } from '../../../../shared/host-copy/host-copy'

/** An Manta account sign-in failure in the UI language; null for any other code or a
 *  message missing its parameters, so the caller shows the host's English. */
export function mantaAccountRefusalText(
  code: string,
  t: Translate,
  params?: Record<string, string>
): string | null {
  switch (code) {
    case 'mantaAccountCertificateFailed':
      return typeof params?.code === 'string'
        ? t('hostCopy.mantaAccountCertificateFailed', HOST_COPY.mantaAccountCertificateFailed, {
            code: params.code
          })
        : null
    case 'mantaAccountOrgPolicyInvalid':
      return typeof params?.error === 'string'
        ? t('hostCopy.mantaAccountOrgPolicyInvalid', HOST_COPY.mantaAccountOrgPolicyInvalid, {
            error: params.error
          })
        : null
    case 'mantaAccountOrgNotApproved':
      return t('hostCopy.mantaAccountOrgNotApproved', HOST_COPY.mantaAccountOrgNotApproved)
    default:
      return null
  }
}
