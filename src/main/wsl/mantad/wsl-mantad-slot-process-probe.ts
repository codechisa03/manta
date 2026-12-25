/** Whether any process runs from an mantad slot: its server, or a terminal daemon a candidate spawned there, which outlives the candidate's stop. */
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { posixProcessArgsShellFunction } from '../../managed-server/install/mantad-remote-host-support'
import { isMantadInstallDirLive } from '../../managed-server/install/mantad-remote-gc'
import {
  execCommand,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { MantadSlotOptions } from '../../managed-server/activation/mantad-recovery-slot'

// Every shell running this probe carries it in argv, so the probe never counts itself.
const PROBE_MARKER = '__MANTA_SLOT_PROCESS_PROBE__'

/** Prints LIVE, DEAD or UNKNOWN; anything unreadable is UNKNOWN. */
export function wslMantadSlotProcessProbeCommand(
  host: RemoteHostPlatform,
  slotDir: string,
  userDataDir: string
): string {
  const slot = quotePosixShell(`${slotDir.replace(/\/+$/u, '')}/`)
  const daemonDir = quotePosixShell(joinRemotePath(host, userDataDir, 'daemon'))
  const inSlot = `grep -F -e "$mantad_slot" -e "$mantad_real/" | grep -vF -- ${PROBE_MARKER} | grep -q .`
  return [
    `mantad_slot=${slot}; mantad_ddir=${daemonDir}; : ${PROBE_MARKER};`,
    // Node realpaths its entry, so a daemon behind a symlinked home names the resolved slot.
    'mantad_real=$(cd "$mantad_slot" 2>/dev/null && pwd -P) && [ -n "$mantad_real" ] || { echo UNKNOWN; exit 0; };',
    posixProcessArgsShellFunction(),
    // A live daemon whose pid file names it must be identified, not skipped.
    'for mantad_df in "$mantad_ddir"/daemon-v*.pid; do [ -f "$mantad_df" ] || continue;',
    'mantad_dp=$(sed -n \'s/.*"pid":\\([0-9][0-9]*\\).*/\\1/p\' "$mantad_df" | head -n 1);',
    '[ -n "$mantad_dp" ] || continue; kill -0 "$mantad_dp" 2>/dev/null || continue;',
    'mantad_da=$(mantad_args "$mantad_dp") || { echo UNKNOWN; exit 0; };',
    `printf '%s\\n' "$mantad_da" | ${inSlot} && { echo LIVE; exit 0; };`,
    'done;',
    // Capture first so the filters below never list themselves.
    'if mantad_all=$(ps -ww -eo args= 2>/dev/null) && [ -n "$mantad_all" ]; then :;',
    'elif [ -r /proc/self/cmdline ]; then',
    'mantad_all=$(for mantad_p in /proc/[0-9]*; do tr "\\000" " " < "$mantad_p/cmdline" 2>/dev/null; echo; done);',
    'else echo UNKNOWN; exit 0; fi;',
    `if printf '%s\\n' "$mantad_all" | ${inSlot}; then echo LIVE; else echo DEAD; fi`
  ].join(' ')
}

/** True unless both the server's pid file and a process scan prove nothing runs from the slot. */
export async function isWslMantadSlotInUse(
  slot: MantadSlotOptions,
  slotDir: string
): Promise<boolean> {
  if (await isMantadInstallDirLive(slot, slotDir)) {
    return true
  }
  try {
    const answer = await execCommand(
      slot.conn,
      wslMantadSlotProcessProbeCommand(slot.host, slotDir, slot.userDataDir),
      { wrapCommand: true, signal: slot.signal }
    )
    return answer.trim().split('\n').at(-1)?.trim() !== 'DEAD'
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return true
  }
}
