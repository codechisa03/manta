import type { MantadManagedDeferral } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import type { MantadActivationRecord } from '../activation/mantad-activation-record'

type RecordedDeferral = MantadManagedDeferral & { deferredAt: string }

/** Which activation a host is on: a version alone repeats when a host moves away and back. */
export type MantadIncumbent = Pick<MantadActivationRecord, 'active' | 'activatedAt'>

type StoredDeferral = RecordedDeferral & {
  /** The host's activation when the deferral was recorded. */
  incumbentAtDeferral: MantadIncumbent
}

const deferrals = new Map<string, StoredDeferral>()

export function recordManagedMantadUpdateDeferral(
  environmentId: string,
  deferral: MantadManagedDeferral,
  incumbent: MantadIncumbent,
  now = new Date()
): void {
  deferrals.set(environmentId, {
    ...deferral,
    deferredAt: now.toISOString(),
    incumbentAtDeferral: { active: incumbent.active, activatedAt: incumbent.activatedAt }
  })
}

export function clearManagedMantadUpdateDeferral(environmentId: string): void {
  deferrals.delete(environmentId)
}

/** Forget a deferral once the host's activation moves, since it described a host state that is gone
 *  (builds of one release differ only by an unorderable content hash, #38400), or once its candidate
 *  is the build the host runs, since nothing is left to update. */
export function currentManagedMantadUpdateDeferral(
  environmentId: string,
  incumbent: MantadIncumbent
): RecordedDeferral | null {
  const stored = deferrals.get(environmentId)
  if (!stored) {
    return null
  }
  const { incumbentAtDeferral, ...deferral } = stored
  if (
    incumbent.active === deferral.candidateVersion ||
    incumbentAtDeferral.active !== incumbent.active ||
    incumbentAtDeferral.activatedAt !== incumbent.activatedAt
  ) {
    clearManagedMantadUpdateDeferral(environmentId)
    return null
  }
  return deferral
}
