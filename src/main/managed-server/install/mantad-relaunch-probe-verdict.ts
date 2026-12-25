import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/** Seconds a lock with no endpoint metadata must have stood: a live mantad starting up publishes well within it. */
export const MANTAD_UNPUBLISHED_LOCK_MIN_AGE_SECONDS = 30

/** The data-root probe's known answers; the guard maps anything else to OTHER before it reaches stdout. */
export const MANTAD_PROBE_ANSWERS = 'CLEAN | REFUSED | MISSING_SOCK | BAD_META | BUSY | UNKNOWN'

/**
 * Case arms that set `mantad_local_reboot=1` when the data-root probe proves a slot whose PID marker
 * names another boot or PID namespace has no live owner. Any other answer keeps the guard closed.
 * MISSING_SOCK and BAD_META are what an mantad killed mid-start or mid-stop leaves (mantad.lock with
 * no or stale endpoint metadata). Like REFUSED they need that lock's holder proven dead, and the
 * lock must name its PID namespace so the holder is never looked up in ours by PID alone.
 */
export function posixRelaunchProbeVerdictCases(
  host: RemoteHostPlatform,
  fileMtimeExpr: (varName: string) => string
): string {
  const lockHolderDead = 'mantad_path_is_local "$mantad_inst_lock" && mantad_inst_lock_dead'
  const oldLock =
    `mantad_bm_mt=$(${fileMtimeExpr('mantad_inst_lock')}) && case "$mantad_bm_mt" in [0-9]*) ` +
    `[ "$(($(date +%s) - mantad_bm_mt))" -gt ${MANTAD_UNPUBLISHED_LOCK_MIN_AGE_SECONDS} ] ;; *) false ;; esac`
  // REFUSED also passes with no mantad.lock; the others need a named, dead holder (and BAD_META an old lock).
  const linuxOnly =
    host.os === 'darwin'
      ? ''
      : 'REFUSED | MISSING_SOCK | BAD_META) [ "$mantad_is_local_fs" = 1 ] && [ "$mantad_data_root_owned" = 1 ] && ' +
        `if [ -e "$mantad_inst_lock" ]; then ${lockHolderDead} && { [ "$mantad_ns_probe" = REFUSED ] || { [ -n "$(mantad_jstr linuxPidNs "$mantad_inst_lock")" ] && ` +
        `{ [ "$mantad_ns_probe" = MISSING_SOCK ] || { ${oldLock}; }; }; }; }; else [ "$mantad_ns_probe" = REFUSED ]; fi && mantad_local_reboot=1 ;; `
  const clean =
    'CLEAN) [ "$mantad_data_root_owned" = 1 ] && { mantad_rfile_ready || { [ "$mantad_flk" = flock ] && [ "$mantad_is_local_fs" = 1 ] && [ -n "$mantad_lboot" ] && [ "${mantad_pb%:*}" = "${mantad_lboot%:*}" ] && { [ "$mantad_pb_st" = pre:flock ] || case "$mantad_pm_mt" in [0-9]*) [ "$(($(date +%s) - mantad_pm_mt))" -ge 300 ] ;; *) false ;; esac; }; }; } && mantad_local_reboot=1 ;;'
  return `${linuxOnly}${clean}`
}
