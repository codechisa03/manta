import { MANTAD_BUN_RUNTIME_FILENAME } from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import { PRIMARY_RUNTIME_METADATA_FILE } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { E2EE_KEYPAIR_FILENAME } from '../../../shared/remote-runtime/host-store/runtime-e2ee-keypair-file'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { MANTAD_LOCK_FILE_NAME } from '../../mantad/instance-lock/mantad-instance-lock'
import { HOST_INSTALLATION_FILENAME } from '../../runtime/hosts/platform-probe/host-descriptor'
import { DEVICE_REGISTRY_FILENAME } from '../../runtime/rpc/server/pairing/mobile-pairing-files'
import {
  MANTAD_LAUNCH_MACHINE_COMMAND,
  MANTAD_PID_FILENAME,
  MANTAD_PID_MACHINE_FILENAME,
  MANTAD_READINESS_MAX_BYTES,
  POSIX_NO_SUCH_PROCESS_CASE,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from './mantad-remote-host-support'
import { posixCurrentBootIdentityAssignment } from './remote-install-lock-boot-identity'
import { posixEndedPidNamespaceShellFunction } from './mantad-ended-pid-namespace-shell'
import { openPosixLockDescriptor } from './posix-lock-descriptor'
import { posixLaunchMutexOwnerGoneFunction } from './mantad-launch-mutex-owner'
import { runOwnerProbeCommand } from './mantad-loopback-owner-gone-script'
import { MANTAD_PROBE_ANSWERS, posixRelaunchProbeVerdictCases } from './mantad-relaunch-probe-verdict'

// A slot's PID marker can be empty or garbled after a crash; these shell pieces write it safely and judge it fail-closed (#51014).

/** Shell that records `value` at `path` via temp file and rename, so an interrupted write leaves no empty marker. */
export function writeMantadPidAtomicallyCommand(value: string, path: string): string {
  return `{ echo ${value} > "${path}.tmp.$$" && mv -f "${path}.tmp.$$" "${path}" || { rm -f "${path}.tmp.$$"; false; }; }`
}

/** Defines `mantad_slot_busy L S [B]` (0 another process's argv names an entry, 1 none, 2 unprovable) and `mantad_unnamed`. */
export function posixSlotProcessScanShellFunction(): string {
  // The glob expands before this shell forks a reader, so only $$ and $PPID can be the probe.
  // A listed process whose argv cannot be read may run the slot, so it is unprovable, not absent.
  const viaProc =
    'for mantad_sp in /proc/[0-9]*; do mantad_sp=${mantad_sp#/proc/}; ' +
    '{ [ "$mantad_sp" = "$$" ] || [ "$mantad_sp" = "$PPID" ]; } && continue; ' +
    'mantad_sa=$(tr "\\000" " " 2>/dev/null < "/proc/$mantad_sp/cmdline") || ' +
    '{ [ -e "/proc/$mantad_sp" ] && return 2; continue; }; ' +
    'case "$mantad_sa" in *"$1"* | *"$2"*) return 0;; esac; ' +
    // Standalone Bun slots also run BUN_BE_BUN children (detached PTY daemon, CLI); match the server flag.
    'if [ -n "$3" ]; then case "$mantad_sa" in *"$3 --json"*) return 0;; esac; fi; done; return 1;'
  // A subshell that has not exec'd ps yet carries this shell's argv, so skip this shell's children.
  // The match is printed, not exited on, so no shell's last-pipeline-stage semantics matter.
  const viaPs =
    'mantad_sl=$(ps -A -ww -o pid= -o ppid= -o args= 2>/dev/null) && [ -n "$mantad_sl" ] || return 2; ' +
    'mantad_sm=$(printf "%s\\n" "$mantad_sl" | while read -r mantad_sp mantad_spp mantad_sa; do ' +
    '{ [ "$mantad_sp" = "$$" ] || [ "$mantad_sp" = "$PPID" ] || [ "$mantad_spp" = "$$" ]; } && continue; ' +
    // The leading "(" keeps older bash parsers from closing $( at the pattern's ")".
    'case "$mantad_sa" in (*"$1"* | *"$2"*) echo busy; break;; esac; ' +
    'if [ -n "$3" ]; then case "$mantad_sa" in (*"$3 --json"*) echo busy; break;; esac; fi; done); ' +
    '[ -n "$mantad_sm" ] && return 0; return 1;'
  return (
    `mantad_slot_busy() { if [ -r /proc/self/cmdline ]; then ${viaProc} fi; ${viaPs} }; ` +
    // A marker naming no PID is stale only when no process runs this slot.
    'mantad_unnamed() { mantad_slot_busy "$mantad_launcher" "$mantad_server" "$mantad_standalone"; ' +
    'case $? in 1) echo DEAD;; *) echo UNKNOWN;; esac; };'
  )
}

/** Marker line printed before the incumbent PID when a launch reuses an already-running slot process (#59592). */
export const MANTAD_LAUNCH_REUSED_MARKER = 'MANTAD_LAUNCH_REUSED'
/** Marker line printed before exiting nonzero when the launch guard aborts before spawning any process (#59592). */
export const MANTAD_LAUNCH_BLOCKED_MARKER = 'MANTAD_LAUNCH_BLOCKED'
/** Key of the line after that marker naming the refusing check, a short code that `describeMantadLaunchBlocked` spells out. */
export const MANTAD_LAUNCH_BLOCKED_REASON_KEY = 'MANTAD_LAUNCH_BLOCKED_REASON'
/** Marker line printed immediately after this launch attempt spawns a candidate process (#59592). */
export const MANTAD_LAUNCH_SPAWNED_MARKER = 'MANTAD_LAUNCH_SPAWNED'

/** Defines `mantad_matches_args ARGS` verifying strict server argv boundaries (never shells or probes mentioning the path). */
export function posixSlotServerArgsMatchShellFunction(): string {
  return (
    'mantad_matches_args() { mantad_s=$1; ' +
    'while :; do case "$mantad_s" in " "* | "\t"*) mantad_s=${mantad_s#?} ;; *) break ;; esac; done; ' +
    '[ -n "$mantad_s" ] || return 1; ' +
    'for mantad_f in --json --bind --port; do ' +
    'case "$mantad_s" in "$mantad_standalone $mantad_f" | "$mantad_standalone $mantad_f "*) return 0 ;; esac; done; ' +
    'mantad_pre=; ' +
    'for mantad_e in "$mantad_launcher" "$mantad_server"; do for mantad_f in --json --bind --port; do ' +
    'case "$mantad_s" in *" $mantad_e $mantad_f" | *" $mantad_e $mantad_f "*) mantad_pre=${mantad_s%%" $mantad_e $mantad_f"*}; break 2 ;; esac; done; done; ' +
    '[ -n "$mantad_pre" ] || return 1; ' +
    // Strip trailing runtime --flags from the end so paths containing " -- " (e.g. "/home/dev -- work/.../node") stay intact.
    'mantad_rt=$mantad_pre; while :; do case "$mantad_rt" in ' +
    '*" --"*) mantad_tail=${mantad_rt##*" "}; case "$mantad_tail" in ' +
    '--*) case "$mantad_tail" in */* | *\'"\'* | *"\'"* | *";"* | *"*"* | *"?"* | *"["*) break ;; ' +
    '*) mantad_rt=${mantad_rt%" $mantad_tail"} ;; esac ;; *) break ;; esac ;; *) break ;; esac; done; ' +
    'case "$mantad_rt" in "") return 1 ;; /*) [ -x "$mantad_rt" ] || case "$mantad_rt" in *\'"\'* | *";"* | *"|"* | *"&"* | *" -"* | *" /"*) return 1 ;; esac ;; *" "* | *"\t"*) return 1 ;; esac; ' +
    'if { [ -n "${mantad_runtime:-}" ] && [ "$mantad_rt" = "$mantad_runtime" ]; } || { [ -n "${mantad_legacy_rt:-}" ] && [ "$mantad_rt" = "$mantad_legacy_rt" ]; }; then return 0; fi; ' +
    `case "\${mantad_rt##*/}" in node | node[0-9.]* | nodejs | bun | bun[0-9.]* | ${MANTAD_BUN_RUNTIME_FILENAME} | electron) return 0;; *) return 1;; esac; };`
  )
}

/** Defines `mantad_slot_live_pid`: 0 found (`mantad_live_pid`), 1 confirmed none, 2 inconclusive, 3 a matching server we cannot signal: kill -0 failed with anything but ESRCH (EPERM in practice, another UID). */
export function posixSlotLivePidShellFunction(): string {
  // Under hidepid=1 or shared hosts only processes whose UID can own this slot (or unverifiable UID) make unreadable /proc cmdline inconclusive.
  const procOwnFn =
    'mantad_proc_own() { mantad_pid_state "$1"; [ $? -ne 1 ] || return 1; mantad_puid=$(stat -c %u "/proc/$1" 2>/dev/null); ' +
    '[ -z "$mantad_puid" ] || [ -z "$mantad_suid" ] || [ "$mantad_puid" = "$mantad_suid" ] || { [ -n "$mantad_puid_pid" ] && [ "$mantad_puid" = "$mantad_puid_pid" ]; }; }; '
  // Prefer one `ps` snapshot (O(1) spawns on busy hosts), falling back to raw /proc if `ps` truncates argv despite -ww, and checking raw /proc cmdline for Unicode paths (#65477).
  const viaPs =
    'mantad_sl=$(ps -A -ww -o pid= -o ppid= -o args= 2>/dev/null) || mantad_sl=; ' +
    'if [ -n "$mantad_sl" ] && [ -r "/proc/$$/cmdline" ]; then mantad_scl=$(tr "\\000" " " 2>/dev/null < "/proc/$$/cmdline"); mantad_sps=$(ps -ww -o args= -p "$$" 2>/dev/null); [ "${#mantad_sps}" -lt "$(( ${#mantad_scl} - 4 ))" ] && mantad_sl=; fi; ' +
    'if [ -n "$mantad_sl" ]; then ' +
    'mantad_ps_res=$(printf "%s\\n" "$mantad_sl" | { mantad_ps_hit=0; while read -r mantad_sp mantad_spp mantad_sa; do ' +
    '{ [ "$mantad_sp" = "$$" ] || [ "$mantad_sp" = "$PPID" ] || [ "$mantad_spp" = "$$" ]; } && continue; ' +
    'if mantad_matches_args "$mantad_sa"; then ' +
    'mantad_pid_state "$mantad_sp"; case $? in (0) printf "PID:%s\\n" "$mantad_sp"; mantad_ps_hit=1; break;; (2) printf "EPERM\\n"; mantad_ps_hit=1; break;; esac; fi; ' +
    'case "$mantad_sa" in (\\[?*) if [ -e "/proc/$mantad_sp" ] && [ ! -r "/proc/$mantad_sp/cmdline" ] && mantad_proc_own "$mantad_sp"; then printf "UNK\\n"; mantad_ps_hit=1; break; fi ;; (*"mantad.js"* | *"mantad-server.js"* | *"/mantad --"*) ' +
    'if [ -r "/proc/$mantad_sp/cmdline" ]; then ' +
    'if mantad_raw=$(tr "\\000" " " 2>/dev/null < "/proc/$mantad_sp/cmdline"); then ' +
    'if mantad_matches_args "$mantad_raw"; then mantad_pid_state "$mantad_sp"; case $? in (0) printf "PID:%s\\n" "$mantad_sp"; mantad_ps_hit=1; break;; (2) printf "EPERM\\n"; mantad_ps_hit=1; break;; esac; fi; ' +
    'elif [ -e "/proc/$mantad_sp" ] && mantad_proc_own "$mantad_sp"; then printf "UNK\\n"; mantad_ps_hit=1; break; fi; ' +
    'elif [ -e "/proc/$mantad_sp" ] && [ -r /proc/self/cmdline ] && mantad_proc_own "$mantad_sp"; then printf "UNK\\n"; mantad_ps_hit=1; break; fi;; esac; done; [ "$mantad_ps_hit" = 0 ] && printf "NONE\\n"; }); ' +
    'case "$mantad_ps_res" in PID:*) mantad_live_pid=${mantad_ps_res#PID:}; return 0;; NONE) return 1;; EPERM) return 3;; *) return 2;; esac; fi; '
  const viaProc =
    '[ -r /proc/self/cmdline ] || return 2; ' +
    'mantad_unreadable=0; ' +
    'for mantad_sp in /proc/[0-9]*; do mantad_sp=${mantad_sp#/proc/}; ' +
    '{ [ "$mantad_sp" = "$$" ] || [ "$mantad_sp" = "$PPID" ]; } && continue; ' +
    'mantad_sa=$(tr "\\000" " " 2>/dev/null < "/proc/$mantad_sp/cmdline") || mantad_sa=$(tr "\\000" " " 2>/dev/null < "/proc/$mantad_sp/cmdline") || { mantad_proc_own "$mantad_sp" && mantad_unreadable=1; continue; }; ' +
    'if mantad_matches_args "$mantad_sa"; then mantad_pid_state "$mantad_sp"; case $? in 0) mantad_live_pid=$mantad_sp; return 0;; 2) return 3;; esac; fi; done; ' +
    '[ "$mantad_unreadable" = 1 ] && return 2; return 1;'
  return `${procOwnFn}mantad_slot_live_pid() { mantad_live_pid=; if [ -r /proc/self/cmdline ]; then mantad_suid=$(stat -c %u "$mantad_ldir" 2>/dev/null || id -u 2>/dev/null); mantad_puid_pid=$(stat -c %u "$mantad_pid" 2>/dev/null); fi; ${viaPs}${viaProc} };`
}

/** Assigns `mantad_lboot` (boot + PID-namespace identity) and `mantad_pns` (Linux PID-ns inode) consistently across mutex holders. */
export function posixLaunchBootIdentityAssignment(host: RemoteHostPlatform): string {
  const pidNs =
    host.os === 'darwin'
      ? 'mantad_pns=;'
      : 'mantad_pns=$(readlink /proc/self/ns/pid 2>/dev/null); mantad_pns=${mantad_pns#*:}; ' +
        'if [ -z "$mantad_lboot" ] && [ -n "$kernel_boot_id" ] && [ -n "$mantad_pns" ]; then mantad_lboot="linux:$kernel_boot_id:/$mantad_pns"; ' +
        'elif [ -n "$mantad_lboot" ] && [ -n "$mantad_pns" ]; then case "$mantad_lboot" in *:*:*) mantad_lboot="$mantad_lboot/$mantad_pns" ;; *:*) mantad_lboot="$mantad_lboot:$mantad_pns" ;; esac; fi;'
  return `${posixCurrentBootIdentityAssignment(host, 'mantad_lboot')} ${pidNs}`
}

/** Assigns validated persistent `mantad_lmid` matching `profileStateAccessMachineIdentity()` (rejecting all-zero placeholders). */
export function posixMachineIdAssignment(host: RemoteHostPlatform): string {
  return host.os === 'darwin'
    ? 'mantad_lmid=$(ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | sed -n \'s/.*"IOPlatformUUID" = "\\([^"]*\\)".*/\\1/p\' | head -n 1 | tr "A-Z" "a-z"); case "$mantad_lmid" in *[!0-9a-f-]* | 00000000-0000-0000-0000-000000000000) mantad_lmid= ;; ????????-????-????-????-????????????) ;; *) mantad_lmid= ;; esac;'
    : 'mantad_lmid=$(cat /etc/machine-id 2>/dev/null || cat /var/lib/dbus/machine-id 2>/dev/null || :); mantad_lmid=$(printf "%s" "$mantad_lmid" | tr "A-Z" "a-z"); case "$mantad_lmid" in *[!0-9a-f]* | 00000000000000000000000000000000) mantad_lmid= ;; ????????????????????????????????) ;; *) mantad_lmid= ;; esac;'
}

/** Per-slot mutex + live-incumbent guard so duplicate/concurrent launches never clobber live markers (#59592). */
export function posixSlotLaunchGuardCommands(args: {
  host: RemoteHostPlatform
  lockPath: string
  pidFile: string
  readinessFile: string
  slotBootTag: string
  crossNsProbe: string
  launcher: string
  server: string
  standalone: string
  legacyNodePath?: string
  /** The user asked to set the last server's files aside: only proof passes, and it is fingerprinted. */
  setAside?: boolean
}): string[] {
  const machineIdAssignment = posixMachineIdAssignment(args.host)
  const dataRootOwnedCheck =
    // Prove userDataDir belongs to this host/launch before treating REFUSED or CLEAN probes as exit evidence.
    'mantad_data_root_owned=0; if [ "$mantad_is_local_fs" = 1 ] || [ "$mantad_same_machine" = 1 ]; then ' +
    'if [ -n "$mantad_pb" ]; then [ "$(cat "$mantad_data_boot" 2>/dev/null)" = "$mantad_pb" ] && mantad_data_root_owned=1; ' +
    'elif [ "$mantad_is_local_fs" = 1 ]; then mantad_pm_bid=$(head -n 1 "$mantad_pm_file" 2>/dev/null); mantad_cur_bid=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null); ' +
    '[ -n "$mantad_pm_bid" ] && [ "$mantad_pm_bid" = "$mantad_cur_bid" ] && mantad_legacy_data_owned && mantad_data_root_owned=1; fi; fi;'
  const bootTimeAssignment =
    args.host.os === 'darwin'
      ? 'mantad_bt=${mantad_lboot#darwin:};'
      : 'mantad_bt=$(while read -r mantad_k mantad_v _; do [ "$mantad_k" = "btime" ] && { printf "%s" "$mantad_v"; break; }; done < /proc/stat 2>/dev/null);'
  const localPathCheckFn =
    args.host.os === 'darwin'
      ? 'mantad_path_is_local() { [ "$(df -l "$1" 2>/dev/null | wc -l)" -ge 2 ]; };'
      : 'mantad_path_is_local() { ' +
        'mantad_mp=$(stat -c %m "$1" 2>/dev/null); ' +
        'case "$mantad_mp" in /*) ;; *) mantad_mp=$(df -P "$1" 2>/dev/null | { read -r _; read -r _ _ _ _ _ mantad_m && printf "%s" "$mantad_m"; }) ;; esac; ' +
        'case "$mantad_mp" in *" "* | *"\\\\"*) mantad_mp_esc=$(printf "%s" "$mantad_mp" | sed \'s/\\\\/\\\\134/g; s/ /\\\\040/g\') ;; *) mantad_mp_esc=$mantad_mp ;; esac; ' +
        'mantad_fstype=; mantad_fsrc=; ' +
        'if [ -n "$mantad_mp_esc" ] && [ -r /proc/self/mountinfo ]; then ' +
        'while read -r _ _ _ _ mantad_m5 mantad_mrest; do ' +
        'if [ "$mantad_m5" = "$mantad_mp_esc" ]; then mantad_mafter=${mantad_mrest#*" - "}; ' +
        'if [ "$mantad_mafter" != "$mantad_mrest" ]; then mantad_fstype=${mantad_mafter%% *}; mantad_fsrc=${mantad_mafter#* }; mantad_fsrc=${mantad_fsrc%% *}; fi; fi; ' +
        'done < /proc/self/mountinfo; fi; ' +
        'case "$mantad_fsrc" in //*) mantad_fstype= ;; /dev/*) ;; *:*) mantad_fstype= ;; esac; ' +
        'case "$mantad_fstype" in ' +
        'ext2 | ext3 | ext4 | xfs | btrfs | zfs | f2fs | jfs | reiserfs | bcachefs | tmpfs | ramfs | overlay | overlayfs | ecryptfs | vfat | exfat | ntfs | ntfs3 | apfs | hfsplus | ufs | nilfs2 | erofs | squashfs) return 0 ;; ' +
        'fuseblk) case "$mantad_fsrc" in /dev/*) return 0 ;; esac ;; esac; return 1; };'
  const devFlag = args.host.os === 'darwin' ? '-f %d' : '-c %d'
  const fileMtimeExpr = (varName: string): string =>
    args.host.os === 'darwin'
      ? `stat -f %m "$${varName}" 2>/dev/null`
      : `stat -c %Y "$${varName}" 2>/dev/null`
  const flockAcquire =
    args.host.os === 'darwin'
      ? ''
      : `if mantad_path_is_local "$mantad_sd" && command -v flock >/dev/null 2>&1 && ${openPosixLockDescriptor(9, '>>', '"$mantad_llock.flk"')}; then while :; do mantad_fe=$(LC_ALL=C flock -x -n 9 2>&1); mantad_fr=$?; if [ "$mantad_fr" -eq 0 ]; then mantad_flk=flock; break; elif [ "$mantad_fr" -eq 1 ] && [ -z "$mantad_fe" ]; then [ "$(date +%s)" -ge "$mantad_lend" ] && mantad_guard_abort M1; mantad_wstep; else exec 9>&-; break; fi; done; fi; `
  const localRebootCheck =
    `mantad_pm_mt=$(${fileMtimeExpr('mantad_need_reboot_check')}); ` +
    'mantad_is_local_fs=0; mantad_path_is_local "$mantad_need_reboot_check" && mantad_is_local_fs=1; ' +
    'mantad_same_machine=0; [ -n "$mantad_lmid" ] && [ "$mantad_pb_mid" = "$mantad_lmid" ] && mantad_same_machine=1; ' +
    'if [ "$mantad_is_local_fs" = 1 ]; then ' +
    'case "$mantad_pm_mt:$mantad_bt" in [0-9]*:[0-9]*) [ "$mantad_pm_mt" -lt "$mantad_bt" ] && mantad_local_reboot=1 ;; esac; fi; ' +
    'if [ "$mantad_local_reboot" = 0 ]; then ' +
    `${dataRootOwnedCheck} ${runOwnerProbeCommand('mantad_ns_probe', args.setAside)} ` +
    `case "$mantad_ns_probe" in ${posixRelaunchProbeVerdictCases(args.host, fileMtimeExpr)} esac; fi;`
  const inData = (name: string): string => `"$mantad_ud/${name}"`
  return [
    `mantad_llock=${args.lockPath}; mantad_rfile=${args.readinessFile}; mantad_data_boot=${inData(`.mantad-launch-boot-${args.slotBootTag}`)}; mantad_devices_file=${inData(DEVICE_REGISTRY_FILENAME)};`,
    `mantad_host_inst_file=${inData(HOST_INSTALLATION_FILENAME)}; mantad_keypair_file=${inData(E2EE_KEYPAIR_FILENAME)}; mantad_meta_file=${inData(PRIMARY_RUNTIME_METADATA_FILE)}; mantad_inst_lock=${inData(MANTAD_LOCK_FILE_NAME)};`,
    // Define once so WSL direct-exec commands stay well under MAX_COMMAND_LINE_CHARS.
    // The answer is the probe's last non-empty line (a runtime may warn on stdout first); only a known answer is echoed.
    `mantad_ns_probe_fn() { mantad_npo=$( { ${args.crossNsProbe}; } | LC_ALL=C tr -d '\\r' | LC_ALL=C sed -n '/[^[:space:]]/h; \${x;p;}'); case "$mantad_npo" in ${MANTAD_PROBE_ANSWERS} | CLEAN@???? | REFUSED@???? | MISSING_SOCK@????${args.setAside ? ' | HELD:[DPSX]:*' : ''}) echo "$mantad_npo" ;; *) echo OTHER ;; esac; }; mantad_login_umask=$(umask); umask 077; ` +
      `mantad_rfile_ready() { [ -s "$mantad_rfile" ] || return 1; [ "$(head -c ${MANTAD_READINESS_MAX_BYTES + 1} "$mantad_rfile" 2>/dev/null | wc -c)" -le ${MANTAD_READINESS_MAX_BYTES} ] || return 2; head -c ${MANTAD_READINESS_MAX_BYTES} "$mantad_rfile" 2>/dev/null | grep -q '"manta_server_ready"'; };`,
    'mantad_jstr() { sed -n \'s/.*"\'"$1"\'"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p\' ${2:+"$2"} 2>/dev/null | head -n 1; }; ' +
      'mantad_legacy_data_owned() { ' +
      'mantad_rfile_ready || return 1; ' +
      `mantad_rdev=$(head -c ${MANTAD_READINESS_MAX_BYTES} "$mantad_rfile" 2>/dev/null | mantad_jstr deviceId); ` +
      '[ -n "$mantad_rdev" ] && grep -qF "\\"$mantad_rdev\\"" "$mantad_devices_file" 2>/dev/null && return 0; ' +
      `mantad_rcode=$(head -c ${MANTAD_READINESS_MAX_BYTES} "$mantad_rfile" 2>/dev/null | sed -n 's/.*"url"[[:space:]]*:[[:space:]]*"manta:\\/\\/pair?code=\\([^"&]*\\)".*/\\1/p' | head -n 1); ` +
      'if [ -n "$mantad_rcode" ]; then ' +
      'case $(( ${#mantad_rcode} % 4 )) in 2) mantad_rcode="$mantad_rcode==" ;; 3) mantad_rcode="$mantad_rcode=" ;; esac; ' +
      'mantad_rdec=$(printf "%s" "$mantad_rcode" | tr "_-" "/+" | { base64 -d 2>/dev/null || base64 -D 2>/dev/null; }); ' +
      'mantad_inst=$(mantad_jstr installationId "$mantad_host_inst_file"); [ -n "$mantad_inst" ] && case "$mantad_rdec" in *"\\"$mantad_inst\\""*) return 0 ;; esac; ' +
      'mantad_pk=$(mantad_jstr publicKeyB64 "$mantad_keypair_file"); [ -n "$mantad_pk" ] && case "$mantad_rdec" in *"\\"$mantad_pk\\""*) return 0 ;; esac; fi; ' +
      '{ [ -n "$mantad_rdev" ] || [ -n "$mantad_rcode" ]; } && return 1; ' +
      `if [ -e "$mantad_meta_file" ]; then mantad_rrt=$(head -c ${MANTAD_READINESS_MAX_BYTES} "$mantad_rfile" 2>/dev/null | mantad_jstr runtimeId); [ -n "$mantad_rrt" ] && grep -qF "\\"$mantad_rrt\\"" "$mantad_meta_file" 2>/dev/null; return $?; fi; ` +
      // Cleanly stopped legacy slot with pairing.available:false: boundEndpoint was already probed non-Manta/refused; require same local mount as slot.
      `${args.host.os === 'darwin' ? '' : '[ -n "$mantad_pm" ] && '}{ [ -z "$mantad_need_reboot_check" ] || [ "$mantad_need_reboot_check" = "$mantad_pm_file" ]; } && head -c ${MANTAD_READINESS_MAX_BYTES} "$mantad_rfile" 2>/dev/null | grep -q '"boundEndpoint"[[:space:]]*:[[:space:]]*"ws://' && mantad_path_is_local "$mantad_sd" && mantad_path_is_local "$mantad_ud" && mantad_sdev=$(stat ${devFlag} "$mantad_sd" 2>/dev/null) && mantad_udev=$(stat ${devFlag} "$mantad_ud" 2>/dev/null) && [ -n "$mantad_sdev" ] && [ "$mantad_sdev" = "$mantad_udev" ]; };`,
    // Require kernel reboot or verified same-PID-namespace identity before treating mantad.lock as dead on Linux.
    ...posixEndedPidNamespaceShellFunction(args.host),
    `mantad_inst_lock_dead() { ` +
      'mantad_lk_mid=$(mantad_jstr machineIdentity "$mantad_inst_lock"); ' +
      '{ [ -z "$mantad_lk_mid" ] || { [ -n "$mantad_lmid" ] && [ "$mantad_lk_mid" = "$mantad_lmid" ]; }; } || return 1; ' +
      `mantad_lkm=$(${fileMtimeExpr('mantad_inst_lock')}); ` +
      'case "$mantad_lkm:$mantad_bt" in [0-9]*:[0-9]*) [ "$mantad_lkm" -lt "$mantad_bt" ] && return 0 ;; esac; ' +
      `${
        args.host.os === 'darwin'
          ? 'mantad_lk_pid=$(sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' "$mantad_inst_lock" 2>/dev/null | head -n 1); case "$mantad_lk_pid" in "" | 0* | *[!0-9]* | ??????????*) return 1 ;; esac; mantad_pid_state "$mantad_lk_pid"; [ $? -eq 1 ]; };'
          : 'mantad_lk_bid=$(mantad_jstr bootId "$mantad_inst_lock"); mantad_cur_bid=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null); [ -n "$mantad_lk_bid" ] && [ -n "$mantad_cur_bid" ] && [ "$mantad_lk_bid" != "$mantad_cur_bid" ] && return 0; ' +
            'mantad_lk_pns=$(mantad_jstr linuxPidNs "$mantad_inst_lock"); if [ -n "$mantad_lk_pns" ]; then [ -n "$mantad_pns" ] || return 1; if [ "$mantad_lk_pns" != "$mantad_pns" ]; then [ -n "$mantad_lk_bid" ] && [ "$mantad_lk_bid" = "$mantad_cur_bid" ] && [ -n "$mantad_lk_mid" ] && [ -n "$mantad_lmid" ] && mantad_pns_ended "$mantad_lk_pns"; return $?; fi; else mantad_lk_host=$(mantad_jstr host "$mantad_inst_lock"); { [ -z "$mantad_lk_host" ] || [ "$mantad_lk_host" = "$mantad_lnode" ]; } || return 1; case "$mantad_lkm" in [0-9]*) [ "$(($(date +%s) - mantad_lkm))" -ge 300 ] || return 1 ;; *) return 1 ;; esac; fi; ' +
            'mantad_lk_pid=$(sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' "$mantad_inst_lock" 2>/dev/null | head -n 1); case "$mantad_lk_pid" in "" | 0* | *[!0-9]* | ??????????*) return 1 ;; esac; ' +
            'mantad_lk_st=$(mantad_jstr linuxStartTicks "$mantad_inst_lock"); case "$mantad_lk_st" in *[!0-9]*) mantad_lk_st= ;; esac; mantad_pid_state "$mantad_lk_pid"; mantad_lks=$?; [ "$mantad_lks" -eq 1 ] && return 0; [ "$mantad_lks" -eq 0 ] && [ -n "$mantad_lk_st" ] && { mantad_lk_cs=$(mantad_pstart "$mantad_lk_pid" 2>/dev/null); [ -n "$mantad_lk_cs" ] && [ "$mantad_lk_cs" != "$mantad_lk_st" ]; }; };'
      }`,
    posixProcessAliveShellFunction(),
    // 0 live same-UID, 1 proven absent/zombie, 2 EPERM/unverifiable (foreign UID).
    `mantad_pid_state() { mantad_pe=$(LC_ALL=C kill -0 "$1" 2>&1) || { case "$mantad_pe" in ${POSIX_NO_SUCH_PROCESS_CASE}) return 1;; *) return 2;; esac; }; ` +
      'mantad_st=$(ps -o stat= -p "$1" 2>/dev/null) && [ -n "$mantad_st" ] || mantad_st=$(cat "/proc/$1/stat" 2>/dev/null) && mantad_st=${mantad_st##*") "}; ' +
      'case "$mantad_st" in Z*) return 1;; esac; return 0; };',
    posixProcessArgsShellFunction(),
    `mantad_launcher=${args.launcher}; mantad_server=${args.server}; mantad_standalone=${args.standalone};${args.legacyNodePath !== undefined ? ` mantad_legacy_rt=${quotePosixShell(args.legacyNodePath)};` : ''}`,
    posixSlotServerArgsMatchShellFunction(),
    'mantad_matches_slot() { { [ "$1" = "$$" ] || [ "$1" = "$PPID" ]; } && return 1; ' +
      'mantad_ma=$(mantad_args "$1") || return 1; mantad_matches_args "$mantad_ma"; };',
    posixSlotLivePidShellFunction(),
    // Single universal POSIX mutex (mkdir + host/boot/PID-scoped owner file + start-time identity + rmdir; no unmatched globs for zsh NOMATCH).
    'mantad_lock_claim() { mantad_oc=$(ls -1 "$1" 2>/dev/null | grep -c "^owner\\."); [ "${mantad_oc:-0}" -eq 1 ] && [ -e "$1/$mantad_ofile" ]; }; ' +
      'mantad_pstart() { if mantad_ps=$(cat "/proc/$1/stat" 2>/dev/null); then printf "%s\\n" "${mantad_ps##*") "}" | { read -r _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ mantad_p20 _ && printf "%s" "$mantad_p20"; }; else TZ=UTC LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null; fi; }; ' +
      `mantad_guard_abort() { printf "%s\\n%s=%s\\n" ${MANTAD_LAUNCH_BLOCKED_MARKER} ${MANTAD_LAUNCH_BLOCKED_REASON_KEY} "$1"; exit 1; }; ${posixLaunchMutexOwnerGoneFunction(args.host, fileMtimeExpr)} mantad_owner_here() { [ -n "$mantad_lboot" ] && { [ "$1" = "$mantad_lboot" ] || { [ -n "$mantad_pns" ] && [ "\${1%:*}" = "\${mantad_lboot%:*}" ] && [ "\${1#*/}" = "$mantad_pns" ]; }; }; }; mantad_fin_boot() { [ -n "$mantad_lboot" ] && [ "$mantad_flk" = flock ] || return 0; mantad_pbt="$mantad_pid-boot.tmp.$$"; printf "%s\\n%s\\n" "$mantad_lboot" "$mantad_lmid" > "$mantad_pbt" 2>/dev/null && command mv -f "$mantad_pbt" "$mantad_pid-boot" 2>/dev/null || { rm -f "$mantad_pbt" 2>/dev/null; return 1; }; }; ` +
      'mantad_wstep() { sleep 0.05 2>/dev/null || sleep 1; }; ' +
      `${posixLaunchBootIdentityAssignment(args.host)} ${bootTimeAssignment} ${machineIdAssignment} ${localPathCheckFn} ` +
      'mantad_lnode=$(uname -n 2>/dev/null || :); mantad_lid=${mantad_lmid:-$mantad_lnode}; mantad_self_start=$(mantad_pstart "$$" 2>/dev/null || :); ' +
      'mantad_otag=$(printf "%s" "${mantad_lid:-local}_${mantad_lboot:-noboot}" | tr -c "A-Za-z0-9_-" "_"); mantad_ofile="owner.${mantad_otag}.$$"; ' +
      'mantad_ldir="$mantad_llock.d"; mantad_ltmp="$mantad_llock.tmp.${mantad_otag}.$$"; mantad_ticket=; mantad_spid=; mantad_dbt=; mantad_pbt=; mantad_dbb=; mantad_lheld=0; mantad_flk=; ' +
      'trap \'rm -f "$mantad_ltmp" ${mantad_dbt:+"$mantad_dbt"} ${mantad_pbt:+"$mantad_pbt"} ${mantad_dbb:+"$mantad_dbb"} ${mantad_ticket:+"$mantad_ticket"} ${mantad_spid:+"$mantad_spid" "$mantad_spid.tmp"} 2>/dev/null; if [ "$mantad_lheld" = 1 ]; then rm -f "$mantad_ldir/$mantad_ofile" 2>/dev/null; rmdir "$mantad_ldir" 2>/dev/null; fi; exec 9>&- 2>/dev/null\' EXIT; ' +
      "trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM; " +
      `mantad_lend=$(($(date +%s) + 11)); ${flockAcquire}` +
      'mantad_lempty=0; while :; do ' +
      'if mkdir "$mantad_ldir" 2>/dev/null; then ' +
      'if printf "%s\\n%s\\n%s\\n%s\\n" "$mantad_lboot" "$mantad_self_start" "$mantad_lid" "$mantad_flk" > "$mantad_ltmp" 2>/dev/null && { ln "$mantad_ltmp" "$mantad_ldir/$mantad_ofile" 2>/dev/null || { [ ! -e "$mantad_ldir/$mantad_ofile" ] && command mv "$mantad_ltmp" "$mantad_ldir/$mantad_ofile" 2>/dev/null; }; }; then ' +
      'rm -f "$mantad_ltmp" 2>/dev/null; ' +
      'if mantad_lock_claim "$mantad_ldir"; then mantad_lheld=1; break; fi; ' +
      'rm -f "$mantad_ldir/$mantad_ofile" 2>/dev/null; rmdir "$mantad_ldir" 2>/dev/null; ' +
      'else rm -f "$mantad_ltmp" 2>/dev/null; rmdir "$mantad_ldir" 2>/dev/null; fi; ' +
      'else mantad_seen=0; mantad_owners=$(ls -1 "$mantad_ldir" 2>/dev/null | grep "^owner\\."); ' +
      'if [ -n "$mantad_owners" ]; then mantad_seen=1; mantad_lempty=0; ' +
      'printf "%s\\n" "$mantad_owners" | while IFS= read -r mantad_on; do mantad_of="$mantad_ldir/$mantad_on"; [ -e "$mantad_of" ] || continue; ' +
      'mantad_lp=${mantad_on##*.}; ' +
      'mantad_oh=$(head -n 1 "$mantad_of" 2>/dev/null); mantad_os=$(sed -n "2p" "$mantad_of" 2>/dev/null); mantad_omid=$(sed -n "3p" "$mantad_of" 2>/dev/null); mantad_oflk=$(sed -n "4p" "$mantad_of" 2>/dev/null); ' +
      'case "$mantad_lp" in "" | 0* | *[!0-9]* | ??????????* ) ;; * ) ' +
      'mantad_reclaim=0; mantad_owner_gone && mantad_reclaim=1; ' +
      'if [ "$mantad_reclaim" = 1 ]; then rm -f "$mantad_of" 2>/dev/null; rmdir "$mantad_ldir" 2>/dev/null; fi;; esac; done; fi; ' +
      'if [ "$mantad_seen" = 0 ] && [ -d "$mantad_ldir" ]; then ' +
      'mantad_lempty=$((mantad_lempty + 1)); [ "$mantad_lempty" -ge 5 ] && { rmdir "$mantad_ldir" 2>/dev/null; mantad_lempty=0; }; fi; fi; ' +
      '[ "$(date +%s)" -ge "$mantad_lend" ] && mantad_guard_abort M2; ' +
      'mantad_wstep; done;',
    // Never replace markers from another host or isolated PID namespace; verify boot+PID-ns identity independently of hostname.
    `mantad_pm_file="$mantad_pid${MANTAD_PID_MACHINE_FILENAME.slice(MANTAD_PID_FILENAME.length)}";`,
    'mantad_pm_boot_file="$mantad_pid-boot";',
    'mantad_pb=$(head -n 1 "$mantad_pm_boot_file" 2>/dev/null); mantad_pb_mid=$(sed -n "2p" "$mantad_pm_boot_file" 2>/dev/null); mantad_pb_st=$(sed -n "3p" "$mantad_pm_boot_file" 2>/dev/null); mantad_pm=$(cat "$mantad_pm_file" 2>/dev/null); ' +
      'mantad_need_reboot_check=; ' +
      'if [ -n "$mantad_pb" ]; then ' +
      'mantad_same_boot=0; ' +
      'if [ -n "$mantad_lboot" ] && { [ "$mantad_pb" = "$mantad_lboot" ] || { [ -n "$mantad_pns" ] && case "$mantad_pb" in */*) [ "${mantad_pb%:*}" = "${mantad_lboot%:*}" ] && [ "${mantad_pb##*/}" = "$mantad_pns" ] ;; *) false ;; esac; }; }; then mantad_same_boot=1; fi; ' +
      'if [ "$mantad_same_boot" != 1 ] || { [ -n "$mantad_pb_mid" ] && [ -n "$mantad_lmid" ] && [ "$mantad_pb_mid" != "$mantad_lmid" ]; }; then mantad_need_reboot_check=$mantad_pm_boot_file; fi; ' +
      `elif [ -n "$mantad_pm" ]; then mantad_here=$(${MANTAD_LAUNCH_MACHINE_COMMAND} 2>/dev/null); ` +
      '[ "$mantad_pm" != "$mantad_here" ] && mantad_need_reboot_check=$mantad_pm_file; fi; ' +
      'if [ -n "$mantad_need_reboot_check" ]; then ' +
      `mantad_local_reboot=0; ${localRebootCheck} ` +
      '[ "$mantad_local_reboot" = 1 ] || mantad_guard_abort "F:$mantad_ns_probe:$mantad_is_local_fs$mantad_data_root_owned"; fi;',
    `mantad_cur_pid=$(cat ${args.pidFile} 2>/dev/null);`,
    'case "$mantad_cur_pid" in "" | 0* | *[!0-9]* | ??????????* ) ;; ' +
      '* ) if [ "$mantad_cur_pid" != "$$" ] && [ "$mantad_cur_pid" != "$PPID" ]; then ' +
      'mantad_pid_state "$mantad_cur_pid"; mantad_cps=$?; ' +
      'if [ "$mantad_cps" -eq 0 ]; then ' +
      'if mantad_cur_ma=$(mantad_args "$mantad_cur_pid"); then ' +
      `if mantad_matches_args "$mantad_cur_ma"; then printf "%s\\n%s\\n" ${MANTAD_LAUNCH_REUSED_MARKER} "$mantad_cur_pid"; exit 0; fi; ` +
      'elif mantad_alive "$mantad_cur_pid"; then mantad_guard_abort P1; fi; ' +
      'elif [ "$mantad_cps" -eq 2 ]; then ' +
      'if ! mantad_cur_ma=$(mantad_args "$mantad_cur_pid") || mantad_matches_args "$mantad_cur_ma"; then mantad_guard_abort P2; fi; fi; fi;; esac;',
    'mantad_slot_live_pid; mantad_scan_st=$?;',
    // Defer .mantad-pid repair until the caller validates runtime metadata ownership so stale readiness is never promoted to LIVE.
    `if [ "$mantad_scan_st" -eq 0 ] && [ -n "$mantad_live_pid" ]; then printf "%s\\n%s\\n" ${MANTAD_LAUNCH_REUSED_MARKER} "$mantad_live_pid"; exit 0; fi;`,
    'case "$mantad_scan_st" in 2) mantad_guard_abort S1 ;; 3) mantad_guard_abort S2 ;; esac;',
    // Unmarked slots, legacy .mantad-pid-machine, or Linux hosts without PID-ns ID lack namespace identity; probe the data root before replacing markers.
    'if { [ -z "$mantad_pb" ] || { [ -r /proc/self/cmdline ] && [ -z "$mantad_pns" ]; }; } && [ -z "$mantad_need_reboot_check" ]; then ' +
      `${runOwnerProbeCommand('mantad_leg_probe', args.setAside)} ` +
      'case "$mantad_leg_probe" in CLEAN | REFUSED | MISSING_SOCK) ' +
      'mantad_rfile_ready; case $? in 0) mantad_legacy_data_owned || mantad_guard_abort U1 ;; 2) mantad_guard_abort U2 ;; esac; ' +
      'if [ "$mantad_leg_probe" = REFUSED ]; then { mantad_path_is_local "$mantad_meta_file" && { [ ! -e "$mantad_inst_lock" ] || { mantad_path_is_local "$mantad_inst_lock" && mantad_inst_lock_dead; }; }; } || mantad_guard_abort U:REFUSED; fi; ' +
      'if [ "$mantad_leg_probe" = MISSING_SOCK ]; then { [ -e "$mantad_inst_lock" ] && mantad_path_is_local "$mantad_inst_lock" && mantad_inst_lock_dead; } || mantad_guard_abort U:MISSING_SOCK; fi ;; ' +
      'BAD_META) mantad_rfile_ready; case $? in 0) mantad_legacy_data_owned || mantad_guard_abort U1 ;; 2) mantad_guard_abort U2 ;; esac; mantad_leg_ok=0; mantad_leg_lk=; ' +
      `if [ -e "$mantad_inst_lock" ]; then if mantad_path_is_local "$mantad_inst_lock"; then mantad_leg_lk=1; mantad_lkm=$(${fileMtimeExpr('mantad_inst_lock')}); case "$mantad_lkm" in [0-9]*) [ "$(($(date +%s) - mantad_lkm))" -gt 30 ] && mantad_inst_lock_dead && mantad_leg_ok=1 ;; esac; fi; ` +
      `elif [ -e "$mantad_meta_file" ] && mantad_path_is_local "$mantad_meta_file"; then mantad_mm=$(${fileMtimeExpr('mantad_meta_file')}); case "$mantad_mm:$mantad_bt" in [0-9]*:[0-9]*) [ "$mantad_mm" -lt "$mantad_bt" ] && mantad_leg_ok=1 ;; esac; fi; [ "$mantad_leg_ok" = 1 ] || { [ -z "$mantad_leg_lk" ] || mantad_guard_abort U:BAD_META:LOCK; mantad_guard_abort U:BAD_META; } ;; ` +
      '*) mantad_guard_abort "U:$mantad_leg_probe" ;; esac; fi;'
  ]
}

/** Hold the launch lock until the launched PID has exec'd into the server (or exited); only abort proven hung wrappers. */
export function posixWaitForSlotExecCommand(pidExpr: string): string {
  return (
    'mantad_eend=$(($(date +%s) + 10)); ' +
    `while [ "$(date +%s)" -lt "$mantad_eend" ] && mantad_alive ${pidExpr} && ! mantad_matches_slot ${pidExpr}; do mantad_wstep; done; ` +
    `if mantad_matches_slot ${pidExpr}; then :; ` +
    `elif ! mantad_alive ${pidExpr}; then [ ! -e "$mantad_inst_lock" ] && [ ! -e "$mantad_meta_file" ] && [ ! -s "$mantad_rfile" ] && rm -f "$mantad_pid-boot" "$mantad_data_boot" 2>/dev/null || :; ` +
    `else mantad_ea=$(mantad_args ${pidExpr} 2>/dev/null); ` +
    'while :; do case "$mantad_ea" in " "* | "\t"*) mantad_ea=${mantad_ea#?} ;; *) break ;; esac; done; ' +
    'case "$mantad_ea" in sh\\ * | */sh\\ * | bash\\ * | */bash\\ * | dash\\ * | */dash\\ * | zsh\\ * | */zsh\\ * | ash\\ * | */ash\\ * | ksh\\ * | */ksh\\ *) ' +
    `case "$mantad_ea" in *"mantad_matches_slot()"* | *"mantad-launch"*) kill ${pidExpr} 2>/dev/null || :; rm -f "$mantad_pid" 2>/dev/null || :;; esac;; esac; ` +
    'exit 1; fi;'
  )
}
