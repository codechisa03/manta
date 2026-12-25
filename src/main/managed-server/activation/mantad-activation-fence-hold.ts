/** Retry live fences later, clear abandoned bare fences, and require recovery for interrupted journaled state. */
import {
  mantadActivationFenceExists,
  withStaleMantadActivationRecoveryLock,
  type MantadActivationLockOptions
} from './mantad-activation-lock'
import { readMantadActivationTransaction } from './mantad-activation-transaction-store'
import { mantadActivationFenceLockDir } from './mantad-activation-transaction'
import { isRelayInstallLockStale } from '../install/remote-install-lock'
import { findExitedOwnLockToken } from './mantad-exited-own-lock'
import { mantadRemoteBaseDir } from '../install/mantad-remote-windows-node'

export const MANTAD_ACTIVATION_FENCE_BUSY_CODE = 'mantad_activation_fence_busy'
const MANTAD_ACTIVATION_RECOVERY_REQUIRED_CODE = 'mantad_activation_recovery_required'

type MantadActivationFenceRefusal = {
  code: string
  reason: string
  /** Bare stale fence cleared; the caller may retry immediately. */
  cleared?: true
}

export async function mantadActivationFenceRefusal(
  options: MantadActivationLockOptions,
  attempt: string
): Promise<MantadActivationFenceRefusal> {
  const lockDir = mantadActivationFenceLockDir(options.host, options.remoteHome)
  const journal = (await readMantadActivationTransaction(options).catch(() => null)) !== null
  const baseDir = mantadRemoteBaseDir(options.host, options.remoteHome)
  const stale =
    (await findExitedOwnLockToken(options, lockDir, { baseDir, guardsStateMutation: true })) !==
      null || (await isRelayInstallLockStale(options.conn, lockDir, options.host))
  if (stale && !journal && (await clearAbandonedFence(options))) {
    return {
      code: MANTAD_ACTIVATION_FENCE_BUSY_CODE,
      reason: `An abandoned fence held this host and was cleared; the ${attempt} is retried.`,
      cleared: true
    }
  }
  const stuck = stale || (journal && !(await mantadActivationFenceExists(options).catch(() => true)))
  return stuck
    ? {
        code: MANTAD_ACTIVATION_RECOVERY_REQUIRED_CODE,
        reason: `An interrupted update or stop holds this host, so the ${attempt} did not start. Recover it first.`
      }
    : {
        code: MANTAD_ACTIVATION_FENCE_BUSY_CODE,
        reason: `Another run is changing this host’s Manta server, so the ${attempt} did not start. It is retried on a later connect.`
      }
}

/** Drop a stale fence only after rechecking under takeover that no journal appeared. */
async function clearAbandonedFence(options: MantadActivationLockOptions): Promise<boolean> {
  try {
    return await withStaleMantadActivationRecoveryLock(options, async (lock) => {
      if (await readMantadActivationTransaction(options)) {
        lock.retain()
        return false
      }
      return true
    })
  } catch {
    // Failed takeover leaves the fence intact for normal refusal classification.
    return false
  }
}
