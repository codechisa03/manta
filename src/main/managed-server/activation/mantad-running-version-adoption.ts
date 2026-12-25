/** Pair with an already-running foreign build before considering update; an unpaired first deploy cannot census its terminals. */
import { mantadRecoveryRefusalError } from './mantad-launch-blocked'
import type { ServeReadiness } from '../../server/serve-readiness'
import type { MantadManagedDeferral } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import { mantadActivationFenceRefusal } from './mantad-activation-fence-hold'
import { MantadActiveReadinessError, probeActiveMantadReadiness } from './mantad-active-readiness'
import type { MantadActivationRecord } from './mantad-activation-record'
import { readMantadActivationRecord } from './mantad-activation-record-store'
import { wakeStoppedManagedMantad } from '../lifecycle/mantad-managed-wake'
import { refreshManagedMantadSshAuthSock } from '../install/mantad-ssh-auth-sock'
import { resolveMantadSlotIdentity, type MantadSlotOptions } from './mantad-recovery-slot'

export type MantadRunningAdoption = {
  version: string
  readiness: ServeReadiness
  /** Reads the adopted slot's readiness again, e.g. after it rebinds its port. */
  reprobe: () => Promise<ServeReadiness>
}

/** No foreign activation returns null for normal deploy. A held peer fence defers: deploying without pairing would only fail census (#28833). */
export async function adoptRunningMantadVersion(
  slot: MantadSlotOptions,
  record: MantadActivationRecord,
  localVersion: string,
  retryClearedFence = true
): Promise<MantadRunningAdoption | MantadManagedDeferral | null> {
  if (!record.active || record.active === localVersion) {
    return null
  }
  // Wake only on proven server exit; idle stops leave daemon terminals alive.
  const wake = await wakeStoppedManagedMantad(slot)
  switch (wake.outcome) {
    // Another desktop stopped it meanwhile; the deploy's own gates decide.
    case 'not-activated':
      return null
    case 'fenced': {
      // E.g. another desktop starting it after a reboot; a later connect pairs with it.
      const { cleared, ...refusal } = await mantadActivationFenceRefusal(slot, 'server start')
      if (cleared && retryClearedFence) {
        return adoptRunningMantadVersion(slot, record, localVersion, false)
      }
      return { outcome: 'deferred', candidateVersion: localVersion, ...refusal, forceable: false }
    }
    case 'unverifiable':
      throw new MantadActiveReadinessError(
        'unverifiable',
        `Manta ${record.active} runs this host's server, but its process state is unverifiable, ` +
          'so it was left as it is. Try connecting again.'
      )
    case 'recovery-refused':
      throw mantadRecoveryRefusalError(wake)
    case 'serving':
      await refreshManagedMantadSshAuthSock({
        connection: slot.conn,
        host: slot.host,
        userDataDir: slot.userDataDir,
        signal: slot.signal
      })
      break
    case 'started':
      break
  }
  // Re-read activation because wake follows peer changes to the current record.
  const active = (await readMantadActivationRecord(slot)).active
  if (!active || active === localVersion) {
    return null
  }
  const identity = await resolveMantadSlotIdentity(slot, active)
  const reprobe = () =>
    probeActiveMantadReadiness(
      { ...slot, remoteInstallDir: identity.remoteDir },
      { buildHash: identity.buildHash, fullVersion: identity.version }
    )
  return { version: active, readiness: await reprobe(), reprobe }
}
