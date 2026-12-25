import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/**
 * `mantad_owner_gone`: 0 when the launch-mutex owner file being judged (`$mantad_of`, PID
 * `$mantad_lp`, lines `$mantad_oh` boot, `$mantad_os` start, `$mantad_omid` machine, `$mantad_oflk`
 * flock) provably has no live owner, so the guard may remove it.
 * - An owner of this instance (exact boot line) is judged by its PID and start time alone.
 * - An owner naming this boot and PID-namespace id under another PID 1 start (a restarted instance
 *   that got the ended namespace's id back) is judged by its PID first. If that proves nothing (the
 *   PID now names a process we can't signal, or no start time), the cross-instance rules still
 *   apply: a held flock, an ended namespace, an owner file older than this boot.
 * - Any other owner gets only the cross-instance rules.
 */
export function posixLaunchMutexOwnerGoneFunction(
  host: RemoteHostPlatform,
  fileMtimeExpr: (varName: string) => string
): string {
  const endedNamespace =
    host.os === 'darwin'
      ? []
      : ['mantad_owner_ns_ended "$mantad_of" "$mantad_oh" "$mantad_omid" && return 0;']
  return [
    'mantad_owner_gone() {',
    'mantad_omm=0; { { [ -n "$mantad_lid" ] && [ "$mantad_omid" = "$mantad_lid" ]; } || { [ -z "$mantad_lmid" ] && mantad_path_is_local "$mantad_of"; }; } && mantad_omm=1;',
    'mantad_oexact=0; { { [ -n "$mantad_lboot" ] && [ "$mantad_oh" = "$mantad_lboot" ] && [ "$mantad_omm" = 1 ]; } || { [ -z "$mantad_lboot" ] && [ -z "$mantad_oh" ] && mantad_path_is_local "$mantad_of"; }; } && mantad_oexact=1;',
    'if [ "$mantad_oexact" = 1 ] || { [ "$mantad_omm" = 1 ] && mantad_owner_here "$mantad_oh"; }; then',
    'mantad_pid_state "$mantad_lp"; mantad_lps=$?; [ "$mantad_lps" -eq 1 ] && return 0;',
    'if [ "$mantad_lps" -eq 0 ] && [ -n "$mantad_os" ]; then mantad_cs=$(mantad_pstart "$mantad_lp" 2>/dev/null); [ -n "$mantad_cs" ] && [ "$mantad_cs" != "$mantad_os" ] && return 0; fi;',
    '[ "$mantad_oexact" = 1 ] && return 1; fi;',
    // Kernel flock spans Linux PID namespaces: holding FD 9 proves a same-kernel local flock owner exited.
    '[ "$mantad_flk" = flock ] && [ "$mantad_oflk" = flock ] && [ -n "$mantad_lboot" ] && [ "${mantad_oh%:*}" = "${mantad_lboot%:*}" ] && mantad_path_is_local "$mantad_of" && return 0;',
    // Without flock on both sides, a same-kernel owner from an ended WSL PID namespace is still provably gone; otherwise require reboot.
    ...endedNamespace,
    `mantad_om=$(${fileMtimeExpr('mantad_of')});`,
    'case "$mantad_om:$mantad_bt" in [0-9]*:[0-9]*) [ "$mantad_om" -lt "$mantad_bt" ] && mantad_path_is_local "$mantad_of" && return 0 ;; esac; return 1; };'
  ].join(' ')
}
