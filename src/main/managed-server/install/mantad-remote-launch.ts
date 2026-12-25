// Redirect detached candidate stdout to its version directory so readiness does not hold SSH open.
import type { MantadLaunchEnvEntry, MantadLaunchOptions } from './mantad-host-transport'
import {
  MANTAD_LAUNCHER_FILENAME,
  MANTAD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import { MANTAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/mantad-distribution/mantad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  remoteBasename,
  remoteDirname,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import { RELAY_REMOTE_DIR } from './remote-install-root'
import { MANTAD_WSL_HOST_ENV } from '../../../shared/remote-runtime/serve-supervisor/mantad-server-launch-env'
import {
  assertPosixMantadHost as assertPosixHost,
  MANTAD_LOG_FILENAME,
  MANTAD_PID_FILENAME,
  MANTAD_LAUNCH_MACHINE_COMMAND,
  MANTAD_PID_MACHINE_FILENAME,
  MANTAD_READINESS_FILENAME,
  MANTAD_READINESS_MAX_BYTES,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction,
  posixSlotPidReusedShellFunction
} from './mantad-remote-host-support'
import {
  MANTAD_LAUNCH_SPAWNED_MARKER,
  posixSlotProcessScanShellFunction,
  posixWaitForSlotExecCommand,
  writeMantadPidAtomicallyCommand
} from './mantad-remote-pid-marker'
import { settleLeftoversCommand } from './mantad-loopback-owner-gone-script'
import { buildCompactSlotLaunchGuard, mantadProbeMode } from './mantad-cross-ns-probe'
import type { ServeReadiness } from '../../server/serve-readiness'
import { selectMantadSlotRuntimeCommand } from './mantad-remote-runtime'
import { MANTAD_STOP_REQUEST_FILENAME } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'
import { mantadWindowsSlotOpCommand } from './mantad-remote-windows-node'
import {
  captureMantadLaunchSshSessionCommand,
  recordsMantadLaunchSshSession,
  writeMantadLaunchSshSessionCommand
} from './mantad-launch-ssh-session'
import { mantadLaunchSshAuthSockParts } from './mantad-ssh-auth-sock'
import {
  MANTAD_E2E_IDLE_TIMEOUT_ENV,
  readMantadE2EIdleTimeoutMs
} from '../../../shared/remote-runtime/mantad-lifecycle/mantad-idle-exit'
import { MANTAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/mantad-managed-launch-env'

export type MantadLaunchSpec = {
  remoteInstallDir: string
  nodePath: string
  fullVersion: string
  /** Shared across versions; rollback requires a snapshot. */
  userDataDir: string
  bindHost: string
  port: number
  /** Shared activation fence; managed SSH launches may idle out. */
  activationRoot: string
}

/** Older mantad versions ignore these launch variables. */
export function mantadManagedLaunchEnv(
  spec: MantadLaunchSpec,
  env: NodeJS.ProcessEnv = process.env
): [string, string][] {
  const e2eTimeout = readMantadE2EIdleTimeoutMs(env)
  return [
    [MANTAD_MANAGED_ACTIVATION_ROOT_ENV, spec.activationRoot],
    ...(e2eTimeout === null
      ? []
      : [[MANTAD_E2E_IDLE_TIMEOUT_ENV, String(e2eTimeout)] satisfies [string, string]])
  ]
}

/** WSL without systemd kills nohup children with wsl.exe --exec; use a separate session. */
export type MantadLaunchDetach = 'nohup' | 'setsid'

/** Halving V8's 16 MB semi-spaces saves ~30 MB idle RSS; a CLI flag because the heap cannot be resized later. */
export const MANTAD_RUNTIME_V8_FLAGS = '--max-semi-space-size=8'

/** Pass bind explicitly so launch policy cannot change with installed-version defaults. */
export function mantadLaunchCommand(
  host: RemoteHostPlatform,
  spec: MantadLaunchSpec,
  detach: MantadLaunchDetach = 'nohup',
  hostEnv: readonly MantadLaunchEnvEntry[] = [],
  options: MantadLaunchOptions = {}
): string {
  assertPosixHost(host)
  const probe = mantadProbeMode(detach === 'setsid', options.setAsideLeftovers)
  const authSock = mantadLaunchSshAuthSockParts(options.preparedSshAuthSock)
  // Relative artifact paths + single shell variables ($mantad_sd/$mantad_ud) keep long paths O(1) inside WSL command budgets.
  const dir = '"$mantad_sd"'
  const readiness = quotePosixShell(MANTAD_READINESS_FILENAME)
  const log = quotePosixShell(MANTAD_LOG_FILENAME)
  const pidFile = '"$mantad_pid"'
  const entry = `"$mantad_sd/${MANTAD_LAUNCHER_FILENAME}"`
  const standalone = `"$mantad_sd/${MANTAD_STANDALONE_POSIX_EXECUTABLE}"`
  const baseDir = remoteDirname(spec.remoteInstallDir, host)
  // Tighten only the managed root, never an unrelated custom-slot parent.
  const privateDirs = [
    ...(remoteBasename(baseDir, host) === RELAY_REMOTE_DIR ? [quotePosixShell(baseDir)] : []),
    dir
  ]
  // Capture in the launching shell; detached subshell variables do not return here.
  const recordSession = detach === 'nohup' && recordsMantadLaunchSshSession(host)
  const launchEnv = [
    `MANTA_VERSION=${quotePosixShell(spec.fullVersion)}`,
    'MANTA_USER_DATA="$mantad_ud"',
    ...mantadManagedLaunchEnv(spec).map(([name, value]) => `${name}=${quotePosixShell(value)}`)
  ]
  const selectRt = selectMantadSlotRuntimeCommand(host, spec.remoteInstallDir, spec.nodePath, {
    dirVar: 'mantad_sd'
  })
  return [
    `mantad_sd=${quotePosixShell(spec.remoteInstallDir.replace(/\/+$/, '') || '/')}; mantad_ud=${quotePosixShell(spec.userDataDir.replace(/\/+$/, '') || '/')}; mantad_pid="$mantad_sd/${MANTAD_PID_FILENAME}"; mantad_pick_rt() { ${selectRt}; }; mantad_launch_fail() { printf '%s\\n' "$1" >&2; exit 1; };`,
    buildCompactSlotLaunchGuard(host, spec, probe),
    `mantad_wait_exec() { ${posixWaitForSlotExecCommand('"$1"')} }; { chmod 700 ${privateDirs.join(' ')} 2>/dev/null || :; } && cd ${dir} && mantad_pick_rt &&`,
    `if [ -x ${standalone} ]; then mantad_launch_entry=; mantad_launch_v8_flags=; else mantad_launch_entry=${entry}; mantad_launch_v8_flags=${quotePosixShell(MANTAD_RUNTIME_V8_FLAGS)}; fi &&`,
    '{ mantad_lock_claim "$mantad_ldir" || mantad_guard_abort M3; } &&',
    ...(probe === 'ssh' ? [] : [settleLeftoversCommand(probe === 'wsl-set-aside')]),
    // Atomically stage and replace boot ownership markers before truncating readiness or spawning, restoring original data-root marker on failure.
    '{ if [ -n "$mantad_lboot" ]; then mantad_dbt="$mantad_data_boot.tmp.$$"; mantad_pbt="$mantad_pid-boot.tmp.$$"; mantad_dbb="$mantad_data_boot.bak.$$"; ' +
      'mantad_we=$( { mkdir -p "$mantad_ud" && { [ ! -d "$mantad_data_boot" ] || { echo "$mantad_data_boot is a directory"; false; }; } && { [ ! -d "$mantad_pid-boot" ] || { echo "$mantad_pid-boot is a directory"; false; }; } && { [ ! -e "$mantad_data_boot" ] || ln "$mantad_data_boot" "$mantad_dbb" || cp -p "$mantad_data_boot" "$mantad_dbb"; } && ' +
      'printf "%s\\n" "$mantad_lboot" > "$mantad_dbt" && printf "%s\\n%s\\n%s\\n" "$mantad_lboot" "$mantad_lmid" "${mantad_flk:+pre:$mantad_flk}" > "$mantad_pbt" && ' +
      'command mv -f "$mantad_dbt" "$mantad_data_boot" && ' +
      '{ { command mv -f "$mantad_pbt" "$mantad_pid-boot" && { rm -f "$mantad_dbb" || :; }; } || { if [ -e "$mantad_dbb" ]; then command mv -f "$mantad_dbb" "$mantad_data_boot"; else rm -f "$mantad_data_boot"; fi; false; }; }; } 2>&1 ); ' +
      'else mantad_we=$(rm -f "$mantad_pid-boot" "$mantad_data_boot" 2>&1); fi || ' +
      'mantad_launch_fail "could not write launch markers under $mantad_ud or $mantad_sd: ${mantad_we:-unknown error}"; } &&',
    `{ mantad_we=$( { : > ${readiness}; } 2>&1 ) || mantad_launch_fail "could not write $mantad_sd/${MANTAD_READINESS_FILENAME}: \${mantad_we:-unknown error}"; } && chmod 600 ${readiness} && { chmod 600 ${pidFile} ${log} 2>/dev/null || :; } && rm -f ${quotePosixShell(MANTAD_STOP_REQUEST_FILENAME)} || exit 1;`,
    // Record the launching machine right before spawning; absent boot_id on macOS leaves it empty.
    `{ ${MANTAD_LAUNCH_MACHINE_COMMAND};}>"$mantad_pid${MANTAD_PID_MACHINE_FILENAME.slice(MANTAD_PID_FILENAME.length)}" 2>/dev/null;`,
    ...(recordSession ? [captureMantadLaunchSshSessionCommand()] : []),
    ...authSock.sync,
    // A failed write must not leave the previous run's PID to be judged instead (#51014). Not in the
    // && chain: nohup backgrounds that whole chain, where this would race the PID write below.
    `rm -f ${pidFile};`,
    ...(detach === 'setsid'
      ? setsidLaunchTail(spec, readiness, log, pidFile, launchEnv, hostEnv)
      : [
          // Open redirects under 077 before restoring daemon login umask; child clears pre:flock while holding FD 9, then closes FD 9 before exec.
          `{ trap - EXIT INT TERM && mantad_fin_boot && exec 9>&- && umask "$mantad_login_umask" && ${PRESERVE_STRIPPED_BUN_CA_POLICY_SH} && unset BUN_BE_BUN BUN_OPTIONS &&`,
          ...authSock.exportEnv,
          ...launchEnv,
          // exec keeps $! equal to runtime PID; in-place launcher loading also preserves older clients’ argv checks.
          'exec nohup "$mantad_runtime" $mantad_runtime_flags $mantad_launch_v8_flags ${mantad_launch_entry:+"$mantad_launch_entry"}',
          `--json --bind ${quotePosixShell(spec.bindHost)} --port ${String(spec.port)};`,
          `} > ${readiness} 2>> ${log} < /dev/null & mantad_bg=$!; printf "%s\\n%s\\n" ${MANTAD_LAUNCH_SPAWNED_MARKER} "$mantad_bg";`,
          `if ${writeMantadPidAtomicallyCommand('"$mantad_bg"', '$mantad_pid')}; then {`,
          'mantad_wait_exec "$mantad_bg";',
          ...(recordSession
            ? [`${writeMantadLaunchSshSessionCommand(host, spec.userDataDir)} &&`]
            : []),
          `cat ${pidFile}; }; else mantad_wait_exec "$mantad_bg"; false; fi`
        ])
  ].join(' ')
}

// Any stripped BUN_OPTIONS sets the boolean skip signal without shell flag matching.
const PRESERVE_STRIPPED_BUN_CA_POLICY_SH =
  '{ [ -z "${BUN_OPTIONS:-}" ] || export MANTA_OS_CA_POLICY_SET=1; }'

/** setsid -f exits its parent, so the exec child records $$; BusyBox uses background setsid without -f. */
function setsidLaunchTail(
  spec: MantadLaunchSpec,
  readiness: string,
  log: string,
  pidFile: string,
  launchEnv: readonly string[],
  hostEnv: readonly MantadLaunchEnvEntry[]
): string[] {
  return [
    'mantad_attempt="$(date +%s).$$"; mantad_ticket="$mantad_llock.ticket.$mantad_attempt"; mantad_spid="$mantad_llock.spid.$mantad_attempt"; rm -f "$mantad_spid" "$mantad_spid.tmp" 2>/dev/null; : > "$mantad_ticket" || exit 1;',
    ...launchEnv,
    // Only WSL setsid launches receive this marker.
    `${MANTAD_WSL_HOST_ENV}=1`,
    ...hostEnv.map(launchEnvAssignment),
    'sh -c \'mantad_detach() { if setsid -f true >/dev/null 2>&1; then setsid -f "$@"; ' +
      'else setsid "$@" & fi; }; mantad_detach "$@"\' mantad-detach',
    // Detached child writes its PID, finalizes .mantad-pid-boot while still holding FD 9, then closes FD 9 before exec.
    'sh -c \'[ -e "$3" ] || exit 1; echo $$ > "$1.tmp" && mv -f "$1.tmp" "$1" && [ -e "$3" ] && ' +
      '{ [ -z "$4" ] || [ "$6" != flock ] || { printf "%s\\n%s\\n" "$4" "$5" > "$7.tmp.$$" 2>/dev/null && command mv -f "$7.tmp.$$" "$7" 2>/dev/null || { rm -f "$7.tmp.$$" 2>/dev/null; false; }; }; } && ' +
      'exec 9>&- && umask "$2" && shift 7 && ' +
      `${PRESERVE_STRIPPED_BUN_CA_POLICY_SH} && unset BUN_BE_BUN BUN_OPTIONS && exec "$@"' mantad-launch "$mantad_spid"`,
    '"$mantad_login_umask" "$mantad_ticket" "$mantad_lboot" "$mantad_lmid" "$mantad_flk" "$mantad_pid-boot" "$mantad_runtime" $mantad_runtime_flags $mantad_launch_v8_flags ${mantad_launch_entry:+"$mantad_launch_entry"}',
    `--json --bind ${quotePosixShell(spec.bindHost)} --port ${String(spec.port)} > ${readiness} 2>> ${log} < /dev/null && { printf "%s\\n" ${MANTAD_LAUNCH_SPAWNED_MARKER};`,
    'mantad_send=$(($(date +%s) + 5)); while [ ! -s "$mantad_spid" ] && [ "$(date +%s)" -lt "$mantad_send" ]; do mantad_wstep; done; ' +
      'if [ ! -s "$mantad_spid" ]; then rm -f "$mantad_ticket" 2>/dev/null; sleep 0.05 2>/dev/null || :; ' +
      'mantad_bg=$(cat "$mantad_spid" 2>/dev/null); rm -f "$mantad_spid" 2>/dev/null; ' +
      `case "$mantad_bg" in "" | *[!0-9]* ) ;; * ) printf "%s\\n%s\\n" ${MANTAD_LAUNCH_SPAWNED_MARKER} "$mantad_bg"; mantad_wait_exec "$mantad_bg" ;; esac; false; ` +
      'else mantad_bg=$(cat "$mantad_spid" 2>/dev/null); rm -f "$mantad_spid" 2>/dev/null; ' +
      `case "$mantad_bg" in "" | *[!0-9]* ) rm -f "$mantad_ticket" 2>/dev/null; false;; ` +
      `* ) printf "%s\\n%s\\n" ${MANTAD_LAUNCH_SPAWNED_MARKER} "$mantad_bg"; if ${writeMantadPidAtomicallyCommand('"$mantad_bg"', '$mantad_pid')}; then mantad_wait_exec "$mantad_bg" && { rm -f "$mantad_ticket" 2>/dev/null; cat ${pidFile}; }; ` +
      'else mantad_wait_exec "$mantad_bg"; rm -f "$mantad_ticket" 2>/dev/null; false; fi;; esac; fi; }'
  ]
}

function launchEnvAssignment([name, value, mode]: MantadLaunchEnvEntry): string {
  if (mode !== 'keep-existing') {
    return `${assertEnvName(name)}=${quotePosixShell(value)}`
  }
  // Inside "${NAME:-default}" quotes are literal, so only quote-free defaults are expressible.
  if (!/^[A-Za-z0-9._=:,/-]+$/.test(value)) {
    throw new Error(`mantad_launch_env_default_invalid:${name}`)
  }
  return `${assertEnvName(name)}="\${${name}:-${value}}"`
}

function assertEnvName(name: string): string {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) {
    throw new Error(`mantad_launch_env_name_invalid:${name}`)
  }
  return name
}

export function readMantadReadinessCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string
): string {
  assertPosixHost(host)
  const readiness = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, MANTAD_READINESS_FILENAME)
  )
  return `head -c ${MANTAD_READINESS_MAX_BYTES + 1} ${readiness} 2>/dev/null || true`
}

/** LIVE/DEAD/UNKNOWN distinguish proven state from missing/denied identity probes.
 * No PID or readiness file means NEVER_LAUNCHED, which also proves this slot has no process. */
export function mantadLivenessProbeCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string
): string {
  if (isWindowsRemoteHost(host)) {
    return mantadWindowsSlotOpCommand(host, remoteInstallDir, 'liveness', [remoteInstallDir])
  }
  const pidFile = quotePosixShell(joinRemotePath(host, remoteInstallDir, MANTAD_PID_FILENAME))
  const readiness = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, MANTAD_READINESS_FILENAME)
  )
  const launcher = quotePosixShell(joinRemotePath(host, remoteInstallDir, MANTAD_LAUNCHER_FILENAME))
  const server = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, MANTAD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, MANTAD_STANDALONE_POSIX_EXECUTABLE)
  )
  return [
    posixProcessAliveShellFunction({ refuseUnverifiable: true }),
    posixProcessArgsShellFunction(),
    `mantad_launcher=${launcher}; mantad_server=${server}; mantad_standalone=${standalone};`,
    posixSlotPidReusedShellFunction(),
    posixSlotProcessScanShellFunction(),
    `pid=$(cat ${pidFile} 2>/dev/null);`,
    'case "$pid" in',
    `"" ) if [ -e ${pidFile} ] || [ -e ${readiness} ]; then mantad_unnamed; else echo ${MANTAD_NEVER_LAUNCHED}; fi;;`,
    '*[!0-9]* ) mantad_unnamed;;',
    '* ) if mantad_reused "$pid"; then echo DEAD; elif mantad_alive "$pid"; then echo LIVE; else echo DEAD; fi;;',
    'esac'
  ].join(' ')
}

export const MANTAD_NEVER_LAUNCHED = 'NEVER_LAUNCHED'

export type MantadLiveness = 'LIVE' | 'DEAD' | 'UNKNOWN' | typeof MANTAD_NEVER_LAUNCHED

export function parseMantadLiveness(output: string): MantadLiveness {
  const value = output.trim().split('\n').pop()?.trim()
  return value === 'LIVE' || value === 'DEAD' || value === MANTAD_NEVER_LAUNCHED ? value : 'UNKNOWN'
}

/** Only DEAD/NEVER_LAUNCHED permit lifecycle changes; UNKNOWN proves nothing. */
export function mantadLivenessProvenExited(liveness: MantadLiveness): boolean {
  return liveness === 'DEAD' || liveness === MANTAD_NEVER_LAUNCHED
}

export function mantadLivenessAnswerBlocksGc(output: string): boolean {
  return mantadLivenessBlocksGc(parseMantadLiveness(output))
}

export function mantadLivenessBlocksGc(liveness: MantadLiveness): boolean {
  return !mantadLivenessProvenExited(liveness)
}

export type MantadReadinessParse =
  | { state: 'ready'; readiness: ServeReadiness }
  | { state: 'pending' }
  | { state: 'malformed'; reason: string }

/** Treat an unfinished last line as pending; polling can race a candidate stdout append. */
export function parseMantadReadinessOutput(raw: string): MantadReadinessParse {
  if (Buffer.byteLength(raw, 'utf8') > MANTAD_READINESS_MAX_BYTES) {
    return { state: 'malformed', reason: 'readiness payload exceeds the 256 KiB limit' }
  }
  const lines = raw.split('\n')
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) {
      continue
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      // Only an unterminated last line can recover from a partial write.
      return index === lines.length - 1
        ? { state: 'pending' }
        : { state: 'malformed', reason: 'readiness line is not valid JSON' }
    }
    if (typeof parsed !== 'object' || parsed === null) {
      continue
    }
    const payload = parsed as { type?: unknown }
    if (payload.type !== 'manta_server_ready') {
      return {
        state: 'malformed',
        reason: `expected an manta_server_ready line, got type=${JSON.stringify(payload.type)}`
      }
    }
    return { state: 'ready', readiness: toServeReadiness(payload as Record<string, unknown>) }
  }
  return { state: 'pending' }
}

function toServeReadiness(payload: Record<string, unknown>): ServeReadiness {
  return {
    runtimeId: typeof payload.runtimeId === 'string' ? payload.runtimeId : '',
    boundEndpoint: typeof payload.boundEndpoint === 'string' ? payload.boundEndpoint : null,
    advertisedEndpoint:
      typeof payload.advertisedEndpoint === 'string' ? payload.advertisedEndpoint : null,
    managedWslCliReconciliation:
      payload.managedWslCliReconciliation === 'pending' ||
      payload.managedWslCliReconciliation === 'failed'
        ? payload.managedWslCliReconciliation
        : 'settled',
    pairing: payload.pairing as ServeReadiness['pairing'],
    ...(payload.health ? { health: payload.health as ServeReadiness['health'] } : {})
  }
}
