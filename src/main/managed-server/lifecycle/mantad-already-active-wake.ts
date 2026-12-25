import { mantadRecoveryRefusalError } from '../activation/mantad-launch-blocked'
import { MantadCrashLoopError, wakeManagedMantadUnlessCrashLooping } from './mantad-managed-crash-loop'
import { wakeStoppedManagedMantad } from './mantad-managed-wake'
import type { MantadSlotOptions } from '../activation/mantad-recovery-slot'
import { refreshManagedMantadSshAuthSock } from '../install/mantad-ssh-auth-sock'

/** Already-active deploys launch nothing; wake that slot only on proven exit, including after reboot. Return whether it was started. */
export async function wakeAlreadyActiveMantad(
  options: MantadSlotOptions,
  /** SSH-managed hosts share the crash-loop brake with every other automatic wake. */
  managed?: { environmentId: string; hostLabel: string }
): Promise<boolean> {
  const wake = managed
    ? await wakeManagedMantadUnlessCrashLooping(managed.environmentId, managed.hostLabel, options)
    : await wakeStoppedManagedMantad(options)
  if (wake.outcome === 'crash-loop') {
    throw new MantadCrashLoopError(wake.detail)
  }
  if (wake.outcome === 'recovery-refused') {
    throw mantadRecoveryRefusalError(wake)
  }
  if (wake.outcome === 'serving') {
    await refreshManagedMantadSshAuthSock({
      connection: options.conn,
      host: options.host,
      userDataDir: options.userDataDir,
      signal: options.signal
    })
  }
  return wake.outcome === 'started'
}
