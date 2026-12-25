/** Which boot of which machine answered, so a later boot can prove that earlier runs ended. */
import type { MantadSlotOptions } from '../activation/mantad-recovery-slot'
import { isWindowsRemoteHost } from '../../ssh/remote-host/ssh-remote-platform'

/** Seconds come from the host's own clock, so desktop clock skew never enters the comparison. */
export type MachineBoot = { bootId: string; machine: string; bootedAt: number; readAt: number }

/** Linux only; null elsewhere or when any part is missing. */
export async function readMachineBoot(slot: MantadSlotOptions): Promise<MachineBoot | null> {
  if (isWindowsRemoteHost(slot.host)) {
    return null
  }
  try {
    const { execMantadRemote } = await import('../install/mantad-remote-runtime-control')
    const lines = (await execMantadRemote(slot, MANTAD_MACHINE_BOOT_COMMAND)).trim().split('\n')
    const [bootId, hostname, machineId, bootedAt, readAt] = lines.map((line) => line.trim())
    const seconds = (value: string | undefined): number | null =>
      value && /^\d+$/.test(value) ? Number(value) : null
    const booted = seconds(bootedAt)
    const read = seconds(readAt)
    return lines.length === 5 && bootId && hostname && machineId && booted !== null && read !== null
      ? { bootId, machine: `${hostname}\n${machineId}`, bootedAt: booted, readAt: read }
      : null
  } catch {
    return null
  }
}

/** Exported for its shell test. */
export const MANTAD_MACHINE_BOOT_COMMAND =
  '{ cat /proc/sys/kernel/random/boot_id && uname -n && cat /etc/machine-id && ' +
  // Builtins: minimal distros ship no awk (#65477).
  'while read -r mantad_key mantad_value; do if [ "$mantad_key" = btime ]; then ' +
  'printf "%s\\n" "$mantad_value"; break; fi; done < /proc/stat && date +%s; } 2>/dev/null || :'
