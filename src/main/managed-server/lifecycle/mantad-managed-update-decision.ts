import {
  compareAppVersions,
  isValidAppVersion
} from '../../../shared/app-lifecycle/identity/app-version'
import type { MantadManagedPastLiveTerminals } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import type { MantadActivationRecord } from '../activation/mantad-activation-record'
import type { MantadUpdateForce } from '../activation/mantad-update-plan'
import {
  refuseMantadHostDowngrade,
  type MantadHostVersionRefusal
} from '../activation/mantad-host-version-admission'

export type ManagedMantadAutoUpdateSkip =
  | 'current'
  | 'no-template'
  | 'rolled-back'
  | 'failed-before'
  | 'migrating'
  | MantadHostVersionRefusal

/** Connect honors all skips; Update retries local failures/rollbacks; Force also lifts version skips. */
export type MantadUpdateIntent = 'connect' | 'update' | 'force'

export type ManagedMantadAutoUpdatePlan =
  | { action: 'update' }
  | { action: 'skip'; reason: ManagedMantadAutoUpdateSkip }

export function planManagedMantadAutoUpdate(input: {
  record: MantadActivationRecord
  candidateVersion: string | null
  appVersion: string
  failedBefore: boolean
}): ManagedMantadAutoUpdatePlan {
  const { record, candidateVersion } = input
  if (!candidateVersion) {
    return { action: 'skip', reason: 'no-template' }
  }
  if (record.active === candidateVersion) {
    return { action: 'skip', reason: 'current' }
  }
  if (record.rolledBackFrom === candidateVersion) {
    return { action: 'skip', reason: 'rolled-back' }
  }
  const refusal = refuseMantadHostDowngrade(record, candidateVersion, input.appVersion)
  if (refusal) {
    return { action: 'skip', reason: refusal }
  }
  // A stopped host has no serving fallback; retry even after a prior failed attempt.
  if (record.active === null && record.previous !== null) {
    return { action: 'update' }
  }
  return input.failedBefore ? { action: 'skip', reason: 'failed-before' } : { action: 'update' }
}

export function planMantadUpdateForIntent(
  intent: MantadUpdateIntent,
  input: Parameters<typeof planManagedMantadAutoUpdate>[0]
): ManagedMantadAutoUpdatePlan {
  if (intent === 'force') {
    return { action: 'update' }
  }
  if (intent === 'connect') {
    return planManagedMantadAutoUpdate(input)
  }
  const { rolledBackFrom: _retried, ...record } = input.record
  return planManagedMantadAutoUpdate({ ...input, record, failedBefore: false })
}

/** Full force over an uncounted census ends terminals mantad runs itself, so it needs a confirmation, never a bare force. */
export function managedMantadUpdateForce(input: {
  force?: boolean
  pastLiveTerminals?: MantadManagedPastLiveTerminals
  /** The caller confirmed terminals mantad runs itself end, as CLI `--force --yes` does. */
  endInProcessTerminals?: boolean
}): MantadUpdateForce | undefined {
  if (input.pastLiveTerminals) {
    if (input.pastLiveTerminals.legacyChatHandoff) {
      return 'legacy-chats'
    }
    return input.pastLiveTerminals.uncounted ? true : 'live-terminals'
  }
  if (!input.force) {
    return input.force
  }
  return input.endInProcessTerminals === true ? true : 'live-terminals'
}

export function admitMantadRecordForIntent(
  intent: MantadUpdateIntent,
  appVersion: string
): (record: MantadActivationRecord, candidateVersion: string) => string | null {
  return (record, candidateVersion) =>
    mantadUpdateSkipRefusal(
      planMantadUpdateForIntent(intent, {
        record,
        candidateVersion,
        appVersion,
        failedBefore: false
      }),
      record,
      candidateVersion,
      appVersion
    )
}

export function mantadUpdateSkipRefusal(
  plan: ManagedMantadAutoUpdatePlan,
  record: MantadActivationRecord,
  candidateVersion: string,
  appVersion: string
): string | null {
  if (plan.action !== 'skip' || plan.reason === 'current') {
    return null
  }
  return plan.reason === 'rolled-back'
    ? `This host's server rolled back from ${candidateVersion}, so a connect does not activate ` +
        'it again; choose Update or Force to retry it.'
    : `Manta ${record.activeAppVersion} last ran this host's server, newer than this ` +
        `Manta (${appVersion}). Update Manta to start it.`
}

/** Content hashes cannot order updates: compare Manta versions, or for legacy hosts offer only this desktop's previously deferred build. */
export function availableManagedMantadUpdate(input: {
  record: MantadActivationRecord
  candidateVersion: string | null
  appVersion: string
  /** The build this desktop's last Update or connect deferred on this host. */
  deferredCandidateVersion: string | null
}): string | null {
  const { record, candidateVersion, appVersion } = input
  const hostAppVersion = record.activeAppVersion
  if (!candidateVersion || record.active === null || !isValidAppVersion(appVersion)) {
    return null
  }
  const ordered = hostAppVersion
    ? isValidAppVersion(hostAppVersion) && compareAppVersions(appVersion, hostAppVersion) >= 0
    : input.deferredCandidateVersion === candidateVersion
  if (!ordered) {
    return null
  }
  // Connect rules: a build the user rolled back from is not advertised again.
  const plan = planManagedMantadAutoUpdate({
    record,
    candidateVersion,
    appVersion,
    failedBefore: false
  })
  return plan.action === 'update' ? candidateVersion : null
}

/** Update anyway was confirmed over one incumbent build; a build activated since then voids it. */
export function admitConfirmedIncumbent(
  admit: (record: MantadActivationRecord, candidateVersion: string) => string | null,
  incumbentVersion: string | null
): (record: MantadActivationRecord, candidateVersion: string) => string | null {
  return (record, candidateVersion) =>
    record.active !== incumbentVersion
      ? "This host's server changed since the update was confirmed. Review it and update again."
      : admit(record, candidateVersion)
}
