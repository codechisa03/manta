/** Reject activation over state a newer host build may already have migrated. */
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'
import type { MantadActivationRecord } from './mantad-activation-record'

export type MantadHostVersionRefusal = 'host-newer'

export function refuseMantadHostDowngrade(
  record: MantadActivationRecord,
  candidateVersion: string,
  appVersion: string
): MantadHostVersionRefusal | null {
  // Restarting the stopped build cannot downgrade state.
  if (record.active === null && record.previous === candidateVersion) {
    return null
  }
  // Older Stop records omit app version; refuse only proven newer hosts or they would be stranded.
  if (!record.activeAppVersion) {
    return null
  }
  return compareAppVersions(record.activeAppVersion, appVersion) > 0 ? 'host-newer' : null
}
