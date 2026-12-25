// Windows operations use the host script; only POSIX command builders use this guard.
import {
  isWindowsRemoteHost,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'

export class MantadRemoteLaunchUnsupportedError extends Error {
  readonly code = 'mantad_remote_launch_unsupported_host'
  constructor(hostLabel: string) {
    super(
      `This mantad command does not run on a ${hostLabel} host. The install transaction is ` +
        'host-agnostic, but this step is a POSIX command with a separate Windows path.'
    )
    this.name = 'MantadRemoteLaunchUnsupportedError'
  }
}

export function assertPosixMantadHost(host: RemoteHostPlatform): void {
  if (isWindowsRemoteHost(host)) {
    throw new MantadRemoteLaunchUnsupportedError('Windows')
  }
}

/** Candidate stdout containing readiness; bounded below even if other output follows. */
export const MANTAD_READINESS_FILENAME = '.mantad-readiness'
export const MANTAD_LOG_FILENAME = 'mantad.log'
// Candidate stdout is untrusted in size; never read runaway output whole.
export const MANTAD_READINESS_MAX_BYTES = 256 * 1024

export const MANTAD_PID_FILENAME = '.mantad-pid'
/** Pair the PID with boot ID and node name; shared home paths cannot identify a machine. */
export const MANTAD_PID_MACHINE_FILENAME = `${MANTAD_PID_FILENAME}-machine`
/** Emit nothing without a boot ID; launch and later wait compare this identity. */
export const MANTAD_LAUNCH_MACHINE_COMMAND = 'cat /proc/sys/kernel/random/boot_id&&uname -n'

/** Windows pairs PID with creation time because PID reuse alone cannot identify the process. */
export const MANTAD_WINDOWS_PROCESS_FILENAME = '.mantad-process.json'

/** ESRCH text: bash, dash and BusyBox print "No such process"; zsh and ksh print it lowercase (#34149). */
export const POSIX_NO_SUCH_PROCESS_CASE = '*[Nn]"o such process"*'

/** kill -0 includes zombies; ps excludes them, while missing evidence conservatively retains the process. */
export function posixProcessAliveShellFunction(
  options: { refuseUnverifiable?: boolean } = {}
): string {
  // Destructive lifecycle steps need explicit absence; permission failures cannot prove exit.
  const probe = options.refuseUnverifiable
    ? 'probe_error=$(LC_ALL=C kill -0 "$1" 2>&1) || { ' +
      `case "$probe_error" in ${POSIX_NO_SUCH_PROCESS_CASE}) return 1;; ` +
      '*) echo UNKNOWN; exit 0;; esac; }; '
    : 'kill -0 "$1" 2>/dev/null || return 1; '
  return (
    `mantad_alive() { ${probe}` +
    'mantad_stat=$(ps -o stat= -p "$1" 2>/dev/null) && [ -n "$mantad_stat" ] || ' +
    // Field 3 of /proc/<pid>/stat follows the last ")": comm itself may hold spaces or parens.
    'mantad_stat=$(cat "/proc/$1/stat" 2>/dev/null) && mantad_stat=${mantad_stat##*") "}; ' +
    'case "$mantad_stat" in Z*) return 1;; esac; return 0; };'
  )
}

/** Prints a PID's full argv: prefers `/proc` on Linux to avoid 80-col `ps` truncation, falls back to `ps -ww` on BSD/macOS. */
export function posixProcessArgsShellFunction(): string {
  return (
    'mantad_args() { if [ -r "/proc/$1/cmdline" ]; then ' +
    'mantad_argv=$(tr "\\000" " " 2>/dev/null < "/proc/$1/cmdline") || return 1; ' +
    // Kernel threads and zombies have no argv; their stat line still names them.
    '[ -n "$mantad_argv" ] || mantad_argv=$(cat "/proc/$1/stat" 2>/dev/null) || return 1; ' +
    'else mantad_argv=$(ps -ww -o args= -p "$1" 2>/dev/null) && [ -n "$mantad_argv" ] || return 1; fi; ' +
    'printf "%s\\n" "$mantad_argv"; };'
  )
}

/** Defines `mantad_reused PID`: 0 when its argv proves it does not run this slot; unreadable argv proves nothing. Needs `mantad_args`. */
export function posixSlotPidReusedShellFunction(): string {
  // The probe's own shell, or the shell wrapping it, carries the slot paths in its argv; after a
  // restart either can hold the old PID. A shell elsewhere may be an older launcher's live parent.
  // Match standalone server flag `--json` so BUN_BE_BUN child workers (detached daemon/CLI) never mimic server liveness.
  return (
    'mantad_reused() { { [ "$1" = "$$" ] || [ "$1" = "$PPID" ]; } && return 0; ' +
    'args=$(mantad_args "$1") && [ -n "$args" ] && ' +
    'case "$args" in *"$mantad_launcher"* | *"$mantad_server"* | *"$mantad_standalone --json"*) return 1;; *) return 0;; esac; };'
  )
}
