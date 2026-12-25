// Wait on-host in one bounded exec; repeated SSH polling spawned process bursts and triggered Windows EDR.
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import {
  MANTAD_PID_FILENAME,
  MANTAD_PID_MACHINE_FILENAME,
  MANTAD_READINESS_FILENAME,
  MANTAD_READINESS_MAX_BYTES,
  MANTAD_LAUNCH_MACHINE_COMMAND,
  POSIX_NO_SUCH_PROCESS_CASE
} from './mantad-remote-host-support'
import {
  parseMantadReadinessOutput,
  readMantadReadinessCommand,
  type MantadReadinessParse
} from './mantad-remote-launch'
import {
  mantadWindowsSlotOpCommand,
  readMantadWindowsEncodedAnswer
} from './mantad-remote-windows-node'
import { MANTAD_WINDOWS_READINESS_MARKER } from '../host-state/mantad-windows-host-script'

// Stay below the 30-second exec timeout so waits can answer before channel expiry.
export const MANTAD_READINESS_WAIT_MAX_SECONDS = 20

const MANTAD_LAUNCH_EXITED_MARKER = 'MANTAD_LAUNCH_EXITED'

function posixReadinessWaitCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  waitSeconds: number
): string {
  const file = quotePosixShell(joinRemotePath(host, remoteInstallDir, MANTAD_READINESS_FILENAME))
  const read = `head -c ${MANTAD_READINESS_MAX_BYTES + 1} ${file} 2>/dev/null`
  const pidFile = quotePosixShell(joinRemotePath(host, remoteInstallDir, MANTAD_PID_FILENAME))
  const pidMachine = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, MANTAD_PID_MACHINE_FILENAME)
  )
  return [
    // Fail early only on proven exit from the launching machine; shared homes and unverified PIDs must keep waiting.
    `mantad_launch_here() { mantad_recorded=$(cat ${pidMachine} 2>/dev/null) && [ -n "$mantad_recorded" ] && [ "$mantad_recorded" = "$(${MANTAD_LAUNCH_MACHINE_COMMAND} 2>/dev/null)" ]; };`,
    `mantad_launch_exited() { mantad_launch_here || return 1; pid=$(cat ${pidFile} 2>/dev/null); case "$pid" in "" | *[!0-9]*) return 1;; esac;`,
    `probe_error=$(LC_ALL=C kill -0 "$pid" 2>&1) || { case "$probe_error" in ${POSIX_NO_SUCH_PROCESS_CASE}) return 0;; esac; return 1; };`,
    // A zombie has exited too. /proc first (minimal distros ship no ps, #65477); ps on macOS. State follows the last ") ".
    'if mantad_launch_stat=$(cat "/proc/$pid/stat" 2>/dev/null); then mantad_launch_stat=${mantad_launch_stat##*") "};',
    'else mantad_launch_stat=$(ps -o stat= -p "$pid" 2>/dev/null) || mantad_launch_stat=; fi;',
    'case "$mantad_launch_stat" in Z*) return 0;; esac; return 1; };',
    // Probe fractional sleep once; POSIX hosts may support only integer seconds.
    'if sleep 0.05 2>/dev/null; then mantad_readiness_wait_step=0.05; mantad_readiness_full_every=5;',
    'else mantad_readiness_wait_step=1; mantad_readiness_full_every=1; fi;',
    // Bound elapsed time, not iterations: slow filesystem reads otherwise overrun the client exec deadline.
    `mantad_readiness_wait_end=$(($(date +%s) + ${waitSeconds})); mantad_readiness_polls=0;`,
    // Between full checks (every 0.25 s) only a builtin test watches for the file, so polling spawns nothing.
    `while :; do if [ -s ${file} ] || [ $((mantad_readiness_polls % mantad_readiness_full_every)) -eq 0 ]; then`,
    '[ "$(date +%s)" -lt "$mantad_readiness_wait_end" ] || break;',
    `[ "$(${read} | wc -l)" -gt 0 ] && break;`,
    `[ "$(${read} | wc -c)" -gt ${MANTAD_READINESS_MAX_BYTES} ] && break;`,
    `mantad_launch_exited && { echo ${MANTAD_LAUNCH_EXITED_MARKER}; break; };`,
    'fi; mantad_readiness_polls=$((mantad_readiness_polls + 1)); sleep "$mantad_readiness_wait_step"; done;',
    `${read} || true`
  ].join(' ')
}

export function mantadReadinessWaitCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  waitSeconds: number
): string {
  const seconds = Math.max(0, Math.min(MANTAD_READINESS_WAIT_MAX_SECONDS, Math.ceil(waitSeconds)))
  if (!isWindowsRemoteHost(host)) {
    return posixReadinessWaitCommand(host, remoteInstallDir, seconds)
  }
  return mantadWindowsSlotOpCommand(host, remoteInstallDir, 'readiness-wait', [
    joinRemotePath(host, remoteInstallDir, MANTAD_READINESS_FILENAME),
    String(MANTAD_READINESS_MAX_BYTES),
    String(seconds)
  ])
}

export function parseMantadReadinessWaitOutput(
  host: RemoteHostPlatform,
  output: string
): MantadReadinessParse {
  return parseMantadReadinessOutput(
    isWindowsRemoteHost(host)
      ? (readMantadWindowsEncodedAnswer(output, MANTAD_WINDOWS_READINESS_MARKER) ?? '')
      : withoutLaunchExitedMarker(output)
  )
}

export function mantadLaunchExitedDuringWait(host: RemoteHostPlatform, output: string): boolean {
  return !isWindowsRemoteHost(host) && output.startsWith(`${MANTAD_LAUNCH_EXITED_MARKER}\n`)
}

function withoutLaunchExitedMarker(output: string): string {
  return output.startsWith(`${MANTAD_LAUNCH_EXITED_MARKER}\n`)
    ? output.slice(MANTAD_LAUNCH_EXITED_MARKER.length + 1)
    : output
}

export function readMantadReadinessNowCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string
): string {
  // Windows host wait with zero delay substitutes for the unavailable head command.
  return isWindowsRemoteHost(host)
    ? mantadReadinessWaitCommand(host, remoteInstallDir, 0)
    : readMantadReadinessCommand(host, remoteInstallDir)
}
