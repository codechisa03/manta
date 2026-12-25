/** A slot this connect uploaded whose candidate then failed its start check is deleted, so the next connect re-uploads it instead of relaunching the same broken bytes. */
import { readMantadActivationRecord } from '../../managed-server/activation/mantad-activation-record-store'
import { mantadGcPinnedDirNames } from '../../managed-server/activation/mantad-activation-record'
import {
  probeMantadSlotReadiness,
  provenLiveDaemonVersion
} from '../../managed-server/lifecycle/mantad-managed-version-gc'
import { withMantadActivationLock } from '../../managed-server/activation/mantad-activation-lock'
import { removeRemoteInstallVersionDir } from '../../managed-server/install/remote-install-gc'
import {
  MANTAD_INSTALL_MODEL,
  remoteInstallDirName
} from '../../managed-server/install/remote-install-model'
import { readMantadGcTransactionPins } from '../../managed-server/activation/mantad-gc-transaction-pins'
import {
  mantadSlotDir,
  type MantadSlotOptions
} from '../../managed-server/activation/mantad-recovery-slot'
import type { MantadDeployResult } from '../../managed-server/install/mantad-remote-deploy'
import { isWslMantadSlotInUse } from './wsl-mantad-slot-process-probe'

export async function removeFailedFreshWslMantadInstall(
  slot: MantadSlotOptions,
  deployed: MantadDeployResult
): Promise<void> {
  if (
    deployed.outcome !== 'installed-not-activated' ||
    !deployed.startCheckFailed ||
    !deployed.freshlyInstalled
  ) {
    return
  }
  const version = deployed.fullVersion
  try {
    // Under the activation fence, so no activator can preflight or launch this slot meanwhile.
    const outcome = await withMantadActivationLock(
      slot,
      async () => {
        if (!(await mayRemove(slot, version))) {
          return 'pinned'
        }
        const removed = await removeRemoteInstallVersionDir(
          slot.conn,
          MANTAD_INSTALL_MODEL,
          mantadSlotDir(slot, version),
          slot.host,
          { isDirLive: (dir) => isWslMantadSlotInUse(slot, dir) }
        )
        return removed ? 'removed' : 'in-use'
      },
      () => 'fenced'
    )
    console.warn(
      outcome === 'removed'
        ? `[wsl-mantad] Removed mantad ${version}, which failed its start check after install.`
        : `[wsl-mantad] Kept failed mantad ${version} (${outcome}): it may still be in use.`
    )
  } catch (error) {
    // The connect already failed; a cleanup error must not replace its reason.
    console.warn(`[wsl-mantad] Could not remove failed mantad ${version}:`, error)
  }
}

/** The GC's pins: active, rollback target, the active daemon's build and any journaled slot. */
async function mayRemove(slot: MantadSlotOptions, version: string): Promise<boolean> {
  const dirName = remoteInstallDirName(MANTAD_INSTALL_MODEL, version)
  const record = await readMantadActivationRecord(slot)
  // Nothing active serves terminals; a daemon the rejected candidate left here is caught by the process probe.
  const liveDaemonVersion = record.active
    ? provenLiveDaemonVersion(await probeMantadSlotReadiness(slot, record.active))
    : null
  if (liveDaemonVersion === undefined) {
    return false
  }
  if (mantadGcPinnedDirNames(record, liveDaemonVersion).includes(dirName)) {
    return false
  }
  const transaction = await readMantadGcTransactionPins(slot, { callerHoldsFence: true })
  return transaction.state === 'pinned' && !transaction.dirNames.includes(dirName)
}
