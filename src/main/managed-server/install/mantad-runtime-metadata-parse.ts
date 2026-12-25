import {
  findTransport,
  PRIMARY_RUNTIME_METADATA_FILE,
  type RuntimeMetadata
} from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import {
  MANTAD_LAUNCHER_FILENAME,
  MANTAD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import { MANTAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/mantad-distribution/mantad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { MANTAD_LOCK_FILE_NAME } from '../../mantad/instance-lock/mantad-instance-lock'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  MANTAD_PID_FILENAME,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from './mantad-remote-host-support'
import {
  MANTAD_LAUNCH_REUSED_MARKER,
  posixLaunchBootIdentityAssignment,
  posixMachineIdAssignment,
  posixSlotServerArgsMatchShellFunction,
  writeMantadPidAtomicallyCommand
} from './mantad-remote-pid-marker'
import { openPosixLockDescriptor } from './posix-lock-descriptor'

export const MANTAD_RUNTIME_METADATA_MAX_BYTES = 64 * 1024

export function parseEndpointPort(
  endpoint: string | null | undefined,
  options: { websocketOnly?: boolean } = {}
): number | null {
  if (!endpoint) {
    return null
  }
  try {
    const url = new URL(endpoint)
    const isWs = url.protocol === 'ws:' || url.protocol === 'wss:'
    const isHttp = url.protocol === 'http:' || url.protocol === 'https:'
    if (!isWs && (options.websocketOnly || !isHttp)) {
      return null
    }
    const port = url.port
      ? Number(url.port)
      : url.protocol === 'ws:' || url.protocol === 'http:'
        ? 80
        : 443
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null
  } catch {
    return null
  }
}

function isTransportEntry(value: unknown): value is RuntimeMetadata['transports'][number] {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'kind' in value &&
    typeof value.kind === 'string' &&
    'endpoint' in value &&
    typeof value.endpoint === 'string'
  )
}

function isRuntimeMetadataRecord(value: unknown): value is RuntimeMetadata {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  if (!('pid' in value) || typeof value.pid !== 'number') {
    return false
  }
  if ('transports' in value && value.transports !== undefined) {
    return Array.isArray(value.transports) && value.transports.every(isTransportEntry)
  }
  return 'transport' in value && isTransportEntry(value.transport)
}

/** Extracts a runtime's pid, runtimeId, and websocket port from `manta-runtime.json`. */
export function parseMantadRuntimeMetadataEndpoint(
  raw: string,
  expectedRuntimeId?: string | null
): { pid: number; port: number; runtimeId: string | null } | null {
  if (!raw.trim() || Buffer.byteLength(raw, 'utf8') > MANTAD_RUNTIME_METADATA_MAX_BYTES) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRuntimeMetadataRecord(parsed) || !Number.isSafeInteger(parsed.pid) || parsed.pid <= 0) {
    return null
  }
  const runtimeId =
    typeof parsed.runtimeId === 'string' && parsed.runtimeId ? parsed.runtimeId : null
  if (expectedRuntimeId && runtimeId !== expectedRuntimeId) {
    return null
  }
  const ws = findTransport(parsed, 'websocket')
  const port = parseEndpointPort(ws?.endpoint, { websocketOnly: true })
  return port === null ? null : { pid: parsed.pid, port, runtimeId }
}

export function parseLaunchMarkerPid(output: string, marker: string): number | null {
  const lines = output.split(/\r?\n/u).map((line) => line.trim())
  const idx = lines.lastIndexOf(marker)
  if (idx === -1) {
    return null
  }
  const next = lines[idx + 1] ?? ''
  if (!/^[1-9]\d*$/u.test(next)) {
    return null
  }
  const pid = Number(next)
  return Number.isSafeInteger(pid) ? pid : null
}

export function parseReusedIncumbentPid(output: string): number | null {
  return parseLaunchMarkerPid(output, MANTAD_LAUNCH_REUSED_MARKER)
}

/** Shell fragment verifying that `mantad_mm` (metadata mtime) and `mantad.lock` match the current incarnation of `pidExpr`. */
export function posixMetadataIncarnationCheckShell(
  host: RemoteHostPlatform,
  pidExpr: string,
  lockPath: string
): string {
  return host.os === 'darwin'
    ? `mantad_ls=$(TZ=UTC LC_ALL=C ps -o lstart= -p ${pidExpr} 2>/dev/null | sed 's/^ *//; s/  */ /g'); ` +
        'mantad_psec=$(TZ=UTC LC_ALL=C date -j -f "%a %b %e %T %Y" "$mantad_ls" +%s 2>/dev/null); ' +
        'case "$mantad_mm:$mantad_psec" in [0-9]*:[0-9]*) [ "$mantad_mm" -ge "$((mantad_psec - 1))" ] || exit 0 ;; *) exit 0 ;; esac; ' +
        `if [ -e ${lockPath} ]; then mantad_lkp=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); [ "$mantad_lkp" = ${pidExpr} ] || exit 0; fi;`
    : 'mantad_bt=$(while read -r mantad_k mantad_v _; do [ "$mantad_k" = "btime" ] && { printf "%s" "$mantad_v"; break; }; done < /proc/stat 2>/dev/null); ' +
        `mantad_pt=$(mantad_ps=$(cat "/proc/${pidExpr.replace(/^"|"$/gu, '')}/stat" 2>/dev/null) && printf "%s\\n" "\${mantad_ps##*") "}" | { read -r _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ mantad_p20 _ && printf "%s" "$mantad_p20"; }); ` +
        'mantad_hz=$(getconf CLK_TCK 2>/dev/null); case "$mantad_hz" in "" | 0* | *[!0-9]*) mantad_hz=100 ;; esac; ' +
        'case "$mantad_mm:$mantad_bt:$mantad_pt" in [0-9]*:[0-9]*:[0-9]*) mantad_psec=$((mantad_bt + mantad_pt / mantad_hz)); [ "$mantad_mm" -ge "$((mantad_psec - 1))" ] || exit 0 ;; *) exit 0 ;; esac; ' +
        `if [ -e ${lockPath} ]; then ` +
        `mantad_lkp=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); [ "$mantad_lkp" = ${pidExpr} ] || exit 0; ` +
        `mantad_lkt=$(sed -n 's/.*"linuxStartTicks"[[:space:]]*:[[:space:]]*"\\([0-9]*\\)".*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); [ -z "$mantad_lkt" ] || [ "$mantad_lkt" = "$mantad_pt" ] || exit 0; ` +
        `mantad_lkb=$(sed -n 's/.*"bootId"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); mantad_cb=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null); [ -z "$mantad_lkb" ] || { [ -n "$mantad_cb" ] && [ "$mantad_lkb" = "$mantad_cb" ]; } || exit 0; ` +
        `mantad_lkn=$(sed -n 's/.*"linuxPidNs"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); mantad_cn=$(readlink /proc/self/ns/pid 2>/dev/null); mantad_cn=\${mantad_cn#*:}; [ -z "$mantad_lkn" ] || { [ -n "$mantad_cn" ] && [ "$mantad_lkn" = "$mantad_cn" ]; } || exit 0; fi;`
}

/** Reads `manta-runtime.json` only after proving `pid` is a live server for this slot and its current incarnation owns the metadata snapshot. */
export function posixLiveSlotMetadataCommand(input: {
  host: RemoteHostPlatform
  userDataDir: string
  remoteInstallDir: string
  pid: number
  legacyNodePath?: string
}): string {
  const metadataPath = quotePosixShell(
    joinRemotePath(input.host, input.userDataDir, PRIMARY_RUNTIME_METADATA_FILE)
  )
  const lockPath = quotePosixShell(
    joinRemotePath(input.host, input.userDataDir, MANTAD_LOCK_FILE_NAME)
  )
  const launcher = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, MANTAD_LAUNCHER_FILENAME)
  )
  const server = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, MANTAD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, MANTAD_STANDALONE_POSIX_EXECUTABLE)
  )
  const statStampExpr =
    input.host.os === 'darwin'
      ? `stat -f "%m:%i" ${metadataPath} 2>/dev/null`
      : `stat -c "%Y:%i" ${metadataPath} 2>/dev/null`
  const pid = String(input.pid)
  return [
    `[ -r ${metadataPath} ] || exit 0;`,
    `mantad_st1=$(${statStampExpr}); [ -n "$mantad_st1" ] || exit 0;`,
    `mantad_raw=$(head -c ${MANTAD_RUNTIME_METADATA_MAX_BYTES + 1} ${metadataPath} 2>/dev/null) || exit 0;`,
    `mantad_st2=$(${statStampExpr}); [ "$mantad_st1" = "$mantad_st2" ] || exit 0;`,
    'mantad_mm=${mantad_st1%%:*};',
    posixProcessAliveShellFunction(),
    posixProcessArgsShellFunction(),
    `mantad_launcher=${launcher}; mantad_server=${server}; mantad_standalone=${standalone}; mantad_legacy_rt=${quotePosixShell(input.legacyNodePath ?? '')};`,
    posixSlotServerArgsMatchShellFunction(),
    `mantad_alive ${pid} && mantad_ma=$(mantad_args ${pid}) && mantad_matches_args "$mantad_ma" || exit 0;`,
    posixMetadataIncarnationCheckShell(input.host, pid, lockPath),
    'printf "%s\\n" "$mantad_raw"'
  ].join(' ')
}

/** Repairs a missing/stale `.mantad-pid` while holding the slot launch mutex and revalidating ownership. */
export function posixRepairVerifiedSlotPidCommand(input: {
  host: RemoteHostPlatform
  userDataDir: string
  remoteInstallDir: string
  pid: number
  runtimeId: string
  legacyNodePath?: string
}): string {
  const pidPath = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, MANTAD_PID_FILENAME)
  )
  const metadataPath = quotePosixShell(
    joinRemotePath(input.host, input.userDataDir, PRIMARY_RUNTIME_METADATA_FILE)
  )
  const lockBase = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, '.mantad-launch.lock')
  )
  const launcher = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, MANTAD_LAUNCHER_FILENAME)
  )
  const server = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, MANTAD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, MANTAD_STANDALONE_POSIX_EXECUTABLE)
  )
  const pid = String(input.pid)
  return [
    `mantad_pid=${pidPath}; mantad_llock=${lockBase}; mantad_ldir="$mantad_llock.d";`,
    `[ "$(cat "$mantad_pid" 2>/dev/null)" = ${pid} ] && exit 0;`,
    posixProcessAliveShellFunction(),
    posixProcessArgsShellFunction(),
    `mantad_launcher=${launcher}; mantad_server=${server}; mantad_standalone=${standalone}; mantad_legacy_rt=${quotePosixShell(input.legacyNodePath ?? '')};`,
    posixSlotServerArgsMatchShellFunction(),
    `${posixLaunchBootIdentityAssignment(input.host)} mantad_lnode=$(uname -n 2>/dev/null || :);`,
    posixMachineIdAssignment(input.host),
    'mantad_lid=${mantad_lmid:-$mantad_lnode};',
    'mantad_self_start=$(if mantad_ps=$(cat "/proc/$$/stat" 2>/dev/null); then printf "%s\\n" "${mantad_ps##*") "}" | { read -r _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ mantad_p20 _ && printf "%s" "$mantad_p20"; }; else TZ=UTC LC_ALL=C ps -o lstart= -p "$$" 2>/dev/null; fi);',
    'mantad_otag=$(printf "%s" "${mantad_lid:-local}_${mantad_lboot:-noboot}" | tr -c "A-Za-z0-9_-" "_");',
    'mantad_ofile="owner.r_${mantad_otag}.$$"; mantad_ltmp="$mantad_llock.rtmp.${mantad_otag}.$$"; mantad_lheld=0; mantad_flk=;',
    'trap \'rm -f "$mantad_ltmp" 2>/dev/null; if [ "$mantad_lheld" = 1 ]; then rm -f "$mantad_ldir/$mantad_ofile" 2>/dev/null; rmdir "$mantad_ldir" 2>/dev/null; fi; exec 9>&- 2>/dev/null\' EXIT;',
    ...(input.host.os === 'darwin'
      ? []
      : [
          `if command -v flock >/dev/null 2>&1 && ${openPosixLockDescriptor(9, '>>', '"$mantad_llock.flk"')}; then mantad_fe=$(LC_ALL=C flock -x -n 9 2>&1); mantad_fr=$?; if [ "$mantad_fr" -eq 0 ]; then mantad_flk=flock; elif [ "$mantad_fr" -eq 1 ] && [ -z "$mantad_fe" ]; then exit 0; else exec 9>&-; fi; fi;`
        ]),
    'if mkdir "$mantad_ldir" 2>/dev/null; then',
    'if ( umask 077; printf "%s\\n%s\\n%s\\n%s\\n" "$mantad_lboot" "$mantad_self_start" "$mantad_lid" "$mantad_flk" > "$mantad_ltmp" ) 2>/dev/null && { ln "$mantad_ltmp" "$mantad_ldir/$mantad_ofile" 2>/dev/null || { [ ! -e "$mantad_ldir/$mantad_ofile" ] && command mv "$mantad_ltmp" "$mantad_ldir/$mantad_ofile" 2>/dev/null; }; }; then',
    'rm -f "$mantad_ltmp" 2>/dev/null; mantad_oc=$(ls -1 "$mantad_ldir" 2>/dev/null | grep -c "^owner\\.");',
    'if [ "${mantad_oc:-0}" -eq 1 ] && [ -e "$mantad_ldir/$mantad_ofile" ]; then mantad_lheld=1;',
    `mantad_rpb=$(head -n 1 "$mantad_pid-boot" 2>/dev/null); mantad_rm=$(head -c ${MANTAD_RUNTIME_METADATA_MAX_BYTES + 1} ${metadataPath} 2>/dev/null);`,
    'mantad_rm_pid=$(printf "%s\\n" "$mantad_rm" | sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' | head -n 1);',
    `if [ "$(cat "$mantad_pid" 2>/dev/null)" != ${pid} ] && { [ -z "$mantad_rpb" ] || [ "$mantad_rpb" = "$mantad_lboot" ]; } && [ "$mantad_rm_pid" = ${pid} ] && printf "%s\\n" "$mantad_rm" | grep -qF ${quotePosixShell(`"${input.runtimeId}"`)} && mantad_alive ${pid} && mantad_ma=$(mantad_args ${pid}) && mantad_matches_args "$mantad_ma"; then`,
    `( umask 077; ${writeMantadPidAtomicallyCommand(pid, '$mantad_pid')} ); fi;`,
    'else rm -f "$mantad_ldir/$mantad_ofile" 2>/dev/null; rmdir "$mantad_ldir" 2>/dev/null; fi;',
    'else rm -f "$mantad_ltmp" 2>/dev/null; rmdir "$mantad_ldir" 2>/dev/null; fi; fi'
  ].join(' ')
}
