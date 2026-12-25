/** The Linux account a WSL host runs as, its mantad key, and any other account's mantad in the distro (#49180). */
import { MantadHostUnsupportedError } from '../../mantad/diagnostics/mantad-host-unavailable'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { createWslMantadHostTransport } from './wsl-mantad-host-transport'
import { gateTransportOnBackgroundStops } from './wsl-mantad-background-stop-fences'
import { pinnedWslHostLinuxUser } from './wsl-mantad-host-user'
import { mantadPublicKeyCommand } from '../host-lifecycle/wsl-host-ssh-mantad-conflict'
import type { WslMantadHostTarget } from './wsl-mantad-host-target'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { MANTAD_BUN_RUNTIME_FILENAME } from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'

const USER_MARKER = '__MANTA_WSL_USER__ '
const KEY_MARKER = '__MANTA_WSL_KEY__ '
const PEER_MARKER = '__MANTA_WSL_PEER__ '
// Every managed mantad's argv names its entry this way; the probe's own argv runs as this account.
const MANTAD_ARGV = '/mantad.js --json --bind '
// The runtime names the slot guard accepts for a server. A wrapper such as `su nobody -c "node …"`
// carries the same entry in its argv under its own (often root) uid, so only the runtime names the owner.
const MANTAD_RUNTIMES = `node | node[0-9.]* | nodejs | bun | bun[0-9.]* | ${MANTAD_BUN_RUNTIME_FILENAME} | electron`

/** Test seams: where the probe reads the process list, and the /proc it falls back to. */
type FactsSources = { processes: string; procRoot: string }

/**
 * `uid args` per process. Minimal distros ship no ps (#65477): there, read each process's
 * effective uid from /proc/<pid>/status and its argv from /proc/<pid>/cmdline.
 */
function procProcessesFunction(procRoot: string): string {
  return (
    `_manta_proc_processes() { for _manta_p in ${quotePosixShell(procRoot)}/[0-9]*; do _manta_u=; ` +
    'while read -r _manta_k _manta_r _manta_e _manta_rest; do ' +
    'if [ "$_manta_k" = Uid: ]; then _manta_u=$_manta_e; break; fi; ' +
    'done 2>/dev/null < "$_manta_p/status"; [ -n "$_manta_u" ] || continue; ' +
    'printf \'%s %s\\n\' "$_manta_u" "$(tr \'\\000\' \' \' 2>/dev/null < "$_manta_p/cmdline")"; done; };'
  )
}

const PROCESSES = '{ ps -eo uid=,args= 2>/dev/null || _manta_proc_processes; }'

/** Account and key lines, then the first other account running a managed mantad here, if any. */
export function wslAccountFactsCommand(sources: Partial<FactsSources> = {}): string {
  return [
    procProcessesFunction(sources.procRoot ?? '/proc'),
    `_manta_me=$(id -u); printf '${USER_MARKER}%s %s\\n' "$_manta_me" "$(id -un 2>/dev/null)";`,
    `printf '${KEY_MARKER}%s\\n' "$(${mantadPublicKeyCommand('$HOME')})";`,
    // Builtins only: minimal distros ship no awk (#65477).
    `_manta_peer=$(${sources.processes ?? PROCESSES} | while read -r _manta_uid _manta_args; do`,
    `[ "$_manta_uid" != "$_manta_me" ] || continue;`,
    `case "$_manta_args" in (*${quotePosixShell(MANTAD_ARGV)}*) ;; (*) continue;; esac;`,
    // As the slot guard reads a server's argv: the runtime is everything before the entry's
    // absolute path, less trailing runtime --flags. A wrapper (`su … -c`, `sh -c`) is no runtime.
    `_manta_rt=\${_manta_args%%${quotePosixShell(MANTAD_ARGV)}*}; _manta_rt=\${_manta_rt% /*};`,
    'while :; do case "$_manta_rt" in (*" --"*) _manta_t=${_manta_rt##* };',
    'case "$_manta_t" in (--*/*) break;; (--*) _manta_rt=${_manta_rt%" $_manta_t"};; (*) break;; esac;; (*) break;; esac; done;',
    // As the guard does: an absolute path that is an executable file is a runtime even with ' -' or
    // ' /' in it (say /home/dev -- work/…/node). Otherwise those mark a wrapper's arguments, and a
    // runtime must carry one of the guard's names. The guard's other acceptance, its own exact
    // runtime path, is unknown for a peer; the executable file stands in for it (node-22, say).
    '_manta_ex=; case "$_manta_rt" in ("") continue;; (/*) if [ -f "$_manta_rt" ] && [ -x "$_manta_rt" ]; then _manta_ex=1;',
    'else case "$_manta_rt" in (*" -"* | *" /"*) continue;; esac; fi;; (*" "*) continue;; esac;',
    `[ -n "$_manta_ex" ] || case "\${_manta_rt##*/}" in (${MANTAD_RUNTIMES}) ;; (*) continue;; esac;`,
    'printf %s "$_manta_uid"; break; done);',
    `printf '${PEER_MARKER}%s %s\\n' "$_manta_peer" "$([ -n "$_manta_peer" ] && getent passwd "$_manta_peer" | cut -d: -f1)"`
  ].join(' ')
}

export const WSL_ACCOUNT_FACTS_COMMAND = wslAccountFactsCommand()

/** `name` is null when the account has no passwd entry, so nothing may pin it. */
export type WslLinuxAccount = { uid: string; name: string | null }

export type WslAccountFacts = {
  account?: WslLinuxAccount
  /** This account's mantad host key, or null when it has none yet. */
  ownKey?: string | null
  /** Another account whose managed mantad also runs in this distro (on its own port). */
  otherServerAccount?: WslLinuxAccount
}

function readAccount(line: string, marker: string): WslLinuxAccount | null | undefined {
  if (!line.startsWith(marker)) {
    return undefined
  }
  const [uid = '', name = ''] = line.slice(marker.length).trim().split(/\s+/)
  return /^\d+$/.test(uid) ? { uid, name: name || null } : null
}

/** Null when the lines aren't the command's two lines; otherwise whatever they proved. */
export function readWslAccountFacts(
  userLine: string,
  keyLine: string,
  peerLine: string
): WslAccountFacts | null {
  const account = readAccount(userLine, USER_MARKER)
  const peer = readAccount(peerLine, PEER_MARKER)
  if (account === undefined || peer === undefined || !keyLine.startsWith(KEY_MARKER)) {
    return null
  }
  const ownKey = keyLine.slice(KEY_MARKER.length).trim() || null
  return {
    ...(account ? { account, ownKey } : {}),
    ...(peer && peer.uid !== account?.uid ? { otherServerAccount: peer } : {})
  }
}

const warnedPeers = new Set<string>()

/** Each account's mantad binds its own port, so they coexist; say once that two run here. */
export function noteWslOtherAccountServer(distro: string, other: WslLinuxAccount): void {
  const key = `${distro}\0${other.uid}`
  if (!warnedPeers.has(key)) {
    warnedPeers.add(key)
    console.warn(
      `[wsl-hosts] ${distro} also runs Manta’s server for the Linux user ${accountName(other)}; this host keeps its own account’s server and port.`
    )
  }
}

/** The distro's default account when the host is pinned to another; null when it's the same or unread. */
export async function readWslDefaultUserBesidePin(
  target: WslMantadHostTarget,
  signal: AbortSignal
): Promise<string | null> {
  const pinned = pinnedWslHostLinuxUser(target.distro)
  if (!pinned) {
    return null
  }
  // Its own wsl.exe, unpinned: only the default user's shell can say who that is. Inside a no-boot
  // connect it proves the distro runs first, as every background wsl.exe does.
  const transport = createWslMantadHostTransport({ target, user: null, commandLoops: false, signal })
  try {
    const gated = gateTransportOnBackgroundStops(transport, target.distro)
    const name = (await execCommand(gated, 'id -un', { signal })).trim()
    return name && name !== pinned ? name : null
  } catch {
    return null
  } finally {
    transport.dispose()
  }
}

function accountName(account: WslLinuxAccount): string {
  return account.name ?? `uid ${account.uid}`
}

/** Final until the user's Connect: an unpinned host's default account isn't the paired server's. */
export class WslHostAccountChangedError extends MantadHostUnsupportedError {
  readonly code = 'wsl_host_account_changed'
  constructor(
    readonly distro: string,
    readonly account: WslLinuxAccount
  ) {
    // Neutral: a reset identity looks the same; only Connect's search can tell the user changed.
    super(
      `The Manta server for ${distro}’s default Linux user (${accountName(account)}) isn’t the one ` +
        'this desktop paired with. Click Connect to look for it under the distro’s other Linux ' +
        'users, or remove the WSL host and add it again to use this one.'
    )
    this.name = 'WslHostAccountChangedError'
  }
}

/** Final: no Linux user in the distro holds the paired server, so only a fresh Add helps. */
export class WslHostPairedAccountMissingError extends MantadHostUnsupportedError {
  readonly code = 'wsl_host_paired_account_missing'
  constructor(distro: string) {
    super(
      `No Linux user in ${distro} runs the Manta server this desktop paired with (it was ` +
        'reinstalled, its identity was reset, or Manta couldn’t look as root). Remove the WSL host ' +
        'and add it again.'
    )
    this.name = 'WslHostPairedAccountMissingError'
  }
}
