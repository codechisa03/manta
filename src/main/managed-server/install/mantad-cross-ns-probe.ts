import { createHash } from 'node:crypto'
import { PRIMARY_RUNTIME_METADATA_FILE } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { E2EE_KEYPAIR_FILENAME } from '../../../shared/remote-runtime/host-store/runtime-e2ee-keypair-file'
import {
  MANTAD_LAUNCHER_FILENAME,
  MANTAD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import { MANTAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/mantad-distribution/mantad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { MANTAD_LOCK_FILE_NAME } from '../../mantad/instance-lock/mantad-instance-lock'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { MANTAD_READINESS_FILENAME, MANTAD_READINESS_MAX_BYTES } from './mantad-remote-host-support'
import {
  LEFTOVER_OWNER_SCRIPT,
  LOOPBACK_OWNER_GONE_SCRIPT,
  portStillFreeShellFunction,
  setAsideLeftoversShellFunctions
} from './mantad-loopback-owner-gone-script'
import { posixSlotLaunchGuardCommands } from './mantad-remote-pid-marker'
import { selectMantadSlotRuntimeCommand } from './mantad-remote-runtime'

const GUARD_SHARED_SHELL_NAMES = new Set(
  (
    'mantad_pid mantad_ldir mantad_llock mantad_login_umask mantad_lboot mantad_lmid mantad_data_boot ' +
    'mantad_dbt mantad_pbt mantad_dbb mantad_flk mantad_fin_boot mantad_inst_lock mantad_meta_file mantad_rfile ' +
    'mantad_lock_claim mantad_guard_abort mantad_wstep mantad_ticket mantad_spid mantad_alive mantad_args ' +
    'mantad_port_still_free mantad_set_aside mantad_matches_slot mantad_runtime mantad_runtime_flags mantad_wait_exec ' +
    'mantad_sd mantad_ud mantad_pick_rt mantad_legacy_rt'
  ).split(' ')
)

/** Shortens guard-internal `mantad_*` shell identifiers at emit time so WSL launches stay well within Windows command budgets. */
export function compactPosixGuardShell(parts: readonly string[]): string {
  const map = new Map<string, string>()
  let idx = 0
  return parts.join(' ').replace(/(?<![/.])\bmantad_[a-z0-9_]+\b/gu, (name) => {
    if (GUARD_SHARED_SHELL_NAMES.has(name)) {
      return name
    }
    const existing = map.get(name)
    if (existing) {
      return existing
    }
    const short = `_o${idx++}`
    map.set(name, short)
    return short
  })
}

const CROSS_NS_HELLO =
  '{"type":"e2ee_hello","v":2,"clientPublicKeyB64":"CQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=","clientNonceB64":"AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=","capabilities":{"framing":[2],"payloadKinds":["text","binary"]},"context":{"protocol":"manta-mobile-e2ee","initiator":"mobile","responder":"desktop","transport":"direct"}}'

/** `wsl`: Manta's own WSL connection. Any other host (`ssh`) keeps a timed-out connect as UNKNOWN. */
export type MantadProbeMode = 'ssh' | 'wsl' | 'wsl-set-aside'

export const mantadProbeMode = (wslHost: boolean, setAside = false): MantadProbeMode =>
  wslHost ? (setAside ? 'wsl-set-aside' : 'wsl') : 'ssh'

const OWNER_SCRIPTS: Record<MantadProbeMode, string> = {
  ssh: 'const gone=()=>false,settle=(v,_c,_h,_p,_u,out)=>out(v),sock=(v)=>v;',
  wsl: LOOPBACK_OWNER_GONE_SCRIPT,
  'wsl-set-aside': LEFTOVER_OWNER_SCRIPT
}

export const crossNsNodeSocketProbe = (mode: MantadProbeMode): string =>
  '(()=>{const fs=require("node:fs"),net=require("node:net"),pt=require("node:path"),[m,l,rf]=process.argv.slice(-3),' +
  'E=(v)=>{console.log(v);process.exit(0)},X=(p)=>fs.existsSync(p);' +
  'let s="",w="",kp="",src=m;try{if(fs.statSync(m).size<=65536){const d=JSON.parse(fs.readFileSync(m,"utf8"));' +
  'const ts=Array.isArray(d.transports)?d.transports:(d.transport?[d.transport]:[]);' +
  'const u=ts.find((t)=>t&&t.kind==="unix"&&typeof t.endpoint==="string");s=u?u.endpoint:"";' +
  'const wt=ts.find((t)=>t&&t.kind==="websocket"&&typeof t.endpoint==="string");w=wt?wt.endpoint:"";}}catch{}' +
  `try{const kf=pt.join(pt.dirname(m),${JSON.stringify(E2EE_KEYPAIR_FILENAME)});if(fs.statSync(kf).size<=65536){const k=JSON.parse(fs.readFileSync(kf,"utf8"));if(typeof k.publicKeyB64==="string")kp=k.publicKeyB64;}}catch{}` +
  `if(!s&&!w&&!X(l)&&rf){try{const st=fs.statSync(rf);if(st.size>0&&st.size<=${MANTAD_READINESS_MAX_BYTES}){for(const ln of fs.readFileSync(rf,"utf8").split(/\\r?\\n/)){if(ln.includes("manta_server_ready")){const j=JSON.parse(ln);if(typeof j.boundEndpoint==="string"){w=j.boundEndpoint;src=rf;break;}}}}}catch{}}` +
  `const hp=Buffer.from(${JSON.stringify(CROSS_NS_HELLO)}),wf=Buffer.concat([Buffer.from([0x81,0xfe,hp.length>>8,hp.length&255,0,0,0,0]),hp]);` +
  `${OWNER_SCRIPTS[mode]}` +
  // The guard still wants the lock's holder proven dead, and leftover metadata on a local disk.
  'const free=(er)=>er!=="CLEAN"?er:X(l)?"MISSING_SOCK":X(m)?"REFUSED":er,' +
  'loop=(h)=>net.isIPv4(h)?h.startsWith("127.")||h==="0.0.0.0":/^(::1?|::ffff:(0:0|7f[\\da-f]{2}:[\\da-f]{1,4}))$/i.test(h);' +
  'function tcp(er){try{const u=new URL(w);if(u.protocol!=="ws:")return false;' +
  'const h=u.hostname.replace(/^\\[|\\]$/g,""),p=Number(u.port||80);let buf=Buffer.alloc(0),sent=false,fin=false,up=false;' +
  'const done=(v)=>{if(!fin){fin=true;clearTimeout(tm);settle(v,free(er),h,p,up,(a)=>{t.destroy();E(a);});}};' +
  'const late=()=>done(!up&&loop(h)&&gone(p)?free(er)+"@"+p.toString(16).toUpperCase().padStart(4,"0"):"UNKNOWN");' +
  'const t=net.createConnection({host:h,port:p});const tm=setTimeout(late,1000);t.setTimeout(1000);' +
  't.on("connect",()=>{up=true;t.write(`GET / HTTP/1.1\\r\\nHost: ${u.host}\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\\r\\nSec-WebSocket-Version: 13\\r\\n\\r\\n`);});' +
  't.on("data",(ch)=>{buf=Buffer.concat([buf,ch]);if(buf.length>8192)return done("UNKNOWN");' +
  'if(buf.length>=5&&!buf.subarray(0,5).toString("latin1").startsWith("HTTP/"))return done(er);' +
  'const i=buf.indexOf("\\r\\n\\r\\n");if(i<0)return;' +
  'const st=buf.subarray(0,i).toString("latin1");if(!/^HTTP\\/1\\.1 101\\b/i.test(st))return done(/^HTTP\\/1\\.[01] (?:[23]\\d\\d|40[1345])\\b/i.test(st)?er:"UNKNOWN");' +
  'if(!sent){sent=true;t.write(wf);}' +
  'const b=buf.subarray(i+4);if(b.length<2)return;' +
  'let ln=b[1]&127,o=2;if(ln===126){if(b.length<4)return;ln=(b[2]<<8)|b[3];o=4;}else if(ln===127)return done("UNKNOWN");' +
  'if(b.length<o+ln)return;const f=b.subarray(o,o+ln).toString("utf8");' +
  'if((b[0]&15)===8)return done(f.includes("Invalid e2ee_hello")?"BUSY":"UNKNOWN");' +
  'try{const j=JSON.parse(f);done(j&&j.type==="e2ee_ready"?(!kp||j.desktopPublicKeyB64===kp?"BUSY":typeof j.desktopPublicKeyB64==="string"?er:"UNKNOWN"):"UNKNOWN");}catch{done("UNKNOWN");}});' +
  't.on("end",()=>done("UNKNOWN"));t.on("close",()=>done("UNKNOWN"));t.on("timeout",late);' +
  // Only an accepted connect is reset; it can be before "connect" fires.
  't.on("error",(te)=>{if(te&&te.code==="ECONNRESET")up=true;done(te&&te.code==="ECONNREFUSED"?er:"UNKNOWN");});return true;}catch{return false;}}' +
  'if(!s){if(w&&tcp(X(l)?"MISSING_SOCK":"CLEAN"))return;E(X(l)||X(m)?"BAD_META":"CLEAN");}' +
  'const c=net.createConnection(s);c.setTimeout(1000);' +
  'c.on("connect",()=>{c.destroy();E(sock("BUSY"));});c.on("timeout",()=>{c.destroy();E(sock("UNKNOWN"));});' +
  'c.on("error",(e)=>{if(e&&e.code==="ECONNREFUSED"){if(w&&tcp("REFUSED"))return;E("REFUSED");}' +
  'if(e&&e.code==="ENOENT"){const er=X(l)?"MISSING_SOCK":"CLEAN";if(w&&tcp(er))return;E(er);}E(sock("UNKNOWN"));});})();'

/** Probes the shared Unix/WebSocket runtime across PID namespaces: prints REFUSED, MISSING_SOCK, CLEAN, BAD_META, BUSY, or UNKNOWN. */
export function posixCrossNamespaceDeadProbeCommand(
  host: RemoteHostPlatform,
  userDataDir: string,
  remoteInstallDir: string,
  legacyNodePath = '',
  options: {
    useSlotRuntimeFn?: string
    useDataDirVar?: string
    useReadinessVar?: string
    mode?: MantadProbeMode
  } = {}
): string {
  const metaPath = options.useDataDirVar
    ? `"$${options.useDataDirVar}/${PRIMARY_RUNTIME_METADATA_FILE}"`
    : quotePosixShell(joinRemotePath(host, userDataDir, PRIMARY_RUNTIME_METADATA_FILE))
  const lockPath = options.useDataDirVar
    ? `"$${options.useDataDirVar}/${MANTAD_LOCK_FILE_NAME}"`
    : quotePosixShell(joinRemotePath(host, userDataDir, MANTAD_LOCK_FILE_NAME))
  const readinessPath = options.useReadinessVar ? `"$${options.useReadinessVar}"` : '""'
  const nodeProbe = quotePosixShell(crossNsNodeSocketProbe(options.mode ?? 'ssh'))
  const selectRt =
    options.useSlotRuntimeFn ??
    selectMantadSlotRuntimeCommand(host, remoteInstallDir, legacyNodePath)
  const aotProbe =
    '"$mantad_runtime" --manta-internal-child cross-ns-socket-probe "$mantad_np_m" "$mantad_np_l" "$mantad_np_r"'
  // The compiled probe can't tell a dropped connect from a live server; the script can. The "(" is for old bash inside $().
  const checkedAotProbe = `mantad_np_a=$(${aotProbe}) && case "$mantad_np_a" in ("" | *UNKNOWN*) false ;; (*) printf "%s\\n" "$mantad_np_a" ;; esac ||`
  const aotFirst = { ssh: `${aotProbe} ||`, wsl: checkedAotProbe, 'wsl-set-aside': '' }[
    options.mode ?? 'ssh'
  ]
  const slotProbe =
    `{ unset BUN_OPTIONS BUN_BE_BUN; ${selectRt} && ` +
    'if [ -f "$(dirname "$mantad_runtime")/.aot" ] && [ "$(cat "$(dirname "$mantad_runtime")/.aot" 2>/dev/null)" = "1" ]; then ' +
    `${aotFirst} ` +
    '{ mantad_np_f="${mantad_llock:-$(dirname "$mantad_np_m")/.mantad-probe}.p.$$.cjs"; trap \'rm -f "$mantad_np_f" 2>/dev/null\' EXIT; printf "%s" "$mantad_np_js" > "$mantad_np_f" 2>/dev/null && ' +
    '"$mantad_runtime" --manta-internal-child run-script "$mantad_np_f" "$mantad_np_m" "$mantad_np_l" "$mantad_np_r"; }; ' +
    'else BUN_BE_BUN=1 "$mantad_runtime" -e "$mantad_np_js" "$mantad_np_m" "$mantad_np_l" "$mantad_np_r"; fi; }'
  return (
    `mantad_np_m=${metaPath}; mantad_np_l=${lockPath}; mantad_np_r=${readinessPath}; ` +
    'if [ ! -e "$mantad_np_l" ] && [ ! -e "$mantad_np_m" ] && { [ -z "$mantad_np_r" ] || [ ! -s "$mantad_np_r" ]; }; then echo CLEAN; ' +
    `else mantad_np_js=${nodeProbe}; mantad_np_res=; ` +
    `mantad_np_res=$( ( ${slotProbe} ) 2>/dev/null ) || mantad_np_res=; ` +
    'if [ -z "$mantad_np_res" ] && command -v node >/dev/null 2>&1; then mantad_np_res=$(node -e "$mantad_np_js" "$mantad_np_m" "$mantad_np_l" "$mantad_np_r" 2>/dev/null) || mantad_np_res=; fi; ' +
    'echo "${mantad_np_res:-UNKNOWN}"; fi'
  )
}

/** Builds the compacted slot launch guard bound to `$mantad_sd`, `$mantad_ud`, `$mantad_pid`, and `mantad_pick_rt`. */
export function buildCompactSlotLaunchGuard(
  host: RemoteHostPlatform,
  spec: { remoteInstallDir: string; userDataDir: string; nodePath: string },
  mode: MantadProbeMode = 'ssh'
): string {
  const slotBootTag = createHash('sha256').update(spec.remoteInstallDir).digest('hex').slice(0, 16)
  const compacted = compactPosixGuardShell([
    ...(mode === 'ssh' ? [] : [portStillFreeShellFunction()]),
    ...(mode === 'wsl-set-aside' ? [setAsideLeftoversShellFunctions()] : []),
    ...posixSlotLaunchGuardCommands({
      host,
      lockPath: '"$mantad_sd/.mantad-launch.lock"',
      pidFile: '"$mantad_pid"',
      readinessFile: `"$mantad_sd/${MANTAD_READINESS_FILENAME}"`,
      slotBootTag,
      setAside: mode === 'wsl-set-aside',
      crossNsProbe: posixCrossNamespaceDeadProbeCommand(
        host,
        spec.userDataDir,
        spec.remoteInstallDir,
        spec.nodePath,
        {
          useSlotRuntimeFn: 'mantad_pick_rt',
          useDataDirVar: 'mantad_ud',
          useReadinessVar: 'mantad_rfile',
          mode
        }
      ),
      launcher: `"$mantad_sd/${MANTAD_LAUNCHER_FILENAME}"`,
      server: `"$mantad_sd/${MANTAD_SERVER_ENTRY_FILENAME}"`,
      standalone: `"$mantad_sd/${MANTAD_STANDALONE_POSIX_EXECUTABLE}"`
    })
  ])
  return `mantad_legacy_rt=${quotePosixShell(spec.nodePath)}; ${compacted}`
}
