/** macOS pins Local Network attribution at spawn: SSH-launched terminals can lose LAN access after sshd-session exits (#25934; Apple TN3179). Record the nearest session plus start time and matching slot PID; preserve earlier attribution while a live terminal daemon survives mantad restarts. */
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { MANTAD_PID_FILENAME } from './mantad-remote-host-support'

export const MANTAD_LAUNCH_SSH_SESSION_FILENAME = '.mantad-launch-ssh-session'

const LOCAL_NETWORK_PRIVACY_MAJOR = 15
// Bounds the ancestor walk; real chains are a few processes deep.
const MAX_ANCESTOR_DEPTH = 32

export function recordsMantadLaunchSshSession(host: RemoteHostPlatform): boolean {
  return host.os === 'darwin'
}

/** Choose the nearest sshd ancestor, which exits with this session; a listener farther up would remain alive. */
export function mantadSshSessionAncestorShellFunction(): string {
  return (
    'mantad_ssh_session() { mantad_sp=$1; mantad_si=0; ' +
    `while [ "$mantad_si" -lt ${MAX_ANCESTOR_DEPTH} ]; do ` +
    'case "$mantad_sp" in "" | *[!0-9]* | 0 | 1) return 1;; esac; ' +
    'mantad_sc=$(ps -o comm= -p "$mantad_sp" 2>/dev/null) || return 1; ' +
    'case "${mantad_sc##*/}" in sshd*) ' +
    'mantad_ss=$(ps -o lstart= -p "$mantad_sp" 2>/dev/null) || return 1; ' +
    // Why unquoted: normalizes lstart's padding so a later read compares equal.
    'echo "$mantad_sp" $mantad_ss; return 0;; esac; ' +
    'mantad_sp=$(ps -o ppid= -p "$mantad_sp" 2>/dev/null | tr -d " "); ' +
    'mantad_si=$((mantad_si + 1)); done; return 1; };'
  )
}

/** Capture before detach without failing launch. */
export function captureMantadLaunchSshSessionCommand(): string {
  return (
    `${mantadSshSessionAncestorShellFunction()} ` +
    'mantad_session=$(mantad_ssh_session "$$" 2>/dev/null) || mantad_session=;'
  )
}

function recordPath(host: RemoteHostPlatform, userDataDir: string): string {
  return quotePosixShell(joinRemotePath(host, userDataDir, MANTAD_LAUNCH_SSH_SESSION_FILENAME))
}

/** Return 0 for this root's live daemon, 1 for absence, 2 for unreadable argv; PID files alone may name recycled processes. */
function liveDaemonShellFunction(host: RemoteHostPlatform, userDataDir: string): string {
  const daemonDir = quotePosixShell(joinRemotePath(host, userDataDir, 'daemon'))
  return (
    `mantad_daemon_live() { mantad_ddir=${daemonDir}; for mantad_df in "$mantad_ddir"/daemon-v*.pid; do ` +
    '[ -f "$mantad_df" ] || continue; ' +
    'mantad_dp=$(sed -n \'s/.*"pid":\\([0-9][0-9]*\\).*/\\1/p\' "$mantad_df" | head -n 1); ' +
    '[ -n "$mantad_dp" ] || continue; ' +
    'kill -0 "$mantad_dp" 2>/dev/null || continue; ' +
    'mantad_da=$(ps -o args= -p "$mantad_dp" 2>/dev/null); [ -n "$mantad_da" ] || return 2; ' +
    'case "$mantad_da" in *daemon-entry*"$mantad_ddir"* | *"$mantad_ddir"*daemon-entry*) return 0;; esac; ' +
    'done; return 1; };'
  )
}

/** After recording $!, preserve the live daemon's earlier session; otherwise record this launch's session. */
export function writeMantadLaunchSshSessionCommand(
  host: RemoteHostPlatform,
  userDataDir: string
): string {
  const file = recordPath(host, userDataDir)
  return (
    // First-deploy detach may run before mantad creates its data root.
    `{ mantad_bg=$!; ( umask 077; mkdir -p ${quotePosixShell(userDataDir)} ); ` +
    `${liveDaemonShellFunction(host, userDataDir)} ` +
    'mantad_daemon_live; mantad_dl=$?; ' +
    'if [ "$mantad_dl" = 0 ]; then ' +
    `mantad_prev=$(cat ${file}); rm -f ${file}; set -- $mantad_prev; ` +
    `[ "$#" -lt 3 ] || { shift; ( umask 077; echo "$mantad_bg" "$@" > ${file} ); }; ` +
    // Unreadable daemon identity leaves attribution unknown, never assigned to this launch.
    `elif [ "$mantad_dl" = 2 ]; then rm -f ${file}; ` +
    `else rm -f ${file}; [ -z "$mantad_session" ] || ` +
    `( umask 077; echo "$mantad_bg" $mantad_session > ${file} ); fi; :; } 2>/dev/null`
  )
}

export function mantadLaunchSshSessionProbeCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  userDataDir: string
): string {
  const file = recordPath(host, userDataDir)
  const pidFile = quotePosixShell(joinRemotePath(host, remoteInstallDir, MANTAD_PID_FILENAME))
  return [
    'mantad_mac=$(sw_vers -productVersion 2>/dev/null) || { echo NOT_APPLICABLE; exit 0; };',
    'mantad_major=${mantad_mac%%.*};',
    'case "$mantad_major" in "" | *[!0-9]*) echo UNVERIFIABLE; exit 0;; esac;',
    `[ "$mantad_major" -ge ${LOCAL_NETWORK_PRIVACY_MAJOR} ] || { echo NOT_APPLICABLE; exit 0; };`,
    `mantad_rec=$(cat ${file} 2>/dev/null) || { echo NOT_RECORDED; exit 0; };`,
    `mantad_pid=$(cat ${pidFile} 2>/dev/null);`,
    'set -- $mantad_rec;',
    'case "$1:$2" in *[!0-9:]* | :* | *:) echo NOT_RECORDED; exit 0;; esac;',
    '[ "$1" = "$mantad_pid" ] || { echo NOT_RECORDED; exit 0; };',
    'mantad_sshd=$2; shift 2; mantad_want=$*;',
    // A ps that can't list this shell can't prove another process absent.
    'ps -o pid= -p "$$" >/dev/null 2>&1 || { echo UNVERIFIABLE; exit 0; };',
    'mantad_now=$(ps -o lstart= -p "$mantad_sshd" 2>/dev/null); mantad_now=$(echo $mantad_now);',
    // A reused PID with another start time is a different process: the session is gone.
    'if [ -z "$mantad_now" ] || [ "$mantad_now" != "$mantad_want" ]; then echo EXITED; else echo LIVE; fi'
  ].join(' ')
}

/** `not-recorded` covers older launches and clients: the condition is unknown, never assumed. */
export type MantadLaunchSshSession =
  | 'live'
  | 'exited'
  | 'unverifiable'
  | 'not-recorded'
  | 'not-applicable'

export function parseMantadLaunchSshSession(output: string): MantadLaunchSshSession {
  switch (output.trim().split('\n').pop()?.trim() ?? '') {
    case 'LIVE':
      return 'live'
    case 'EXITED':
      return 'exited'
    case 'NOT_RECORDED':
      return 'not-recorded'
    case 'NOT_APPLICABLE':
      return 'not-applicable'
    default:
      return 'unverifiable'
  }
}
