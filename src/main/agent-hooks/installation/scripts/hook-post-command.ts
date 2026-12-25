import type { AgentHookSource } from '../../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { MANTA_HOOK_RAW_JSON_TRANSPORT } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { AGENT_HOOK_METADATA_CACHE_DIR } from '../../../../shared/agent-hook-listener/transport/agent-hook-spool'
import {
  escapeCurlConfigValueLines,
  posixCurlCommand,
  resolveCurlFdLine,
  resolveEndpointCurlConfigLines
} from './posix-hook-curl-config'

export {
  buildPosixFormHookPostCommand,
  posixCurlCommand,
  type PosixFormHookPostOptions
} from './posix-hook-curl-config'

const PACK_HOOK_METADATA = `printf '%s\\037%s\\037%s\\037%s\\037%s\\037%s' "$MANTA_PANE_KEY" "$MANTA_TAB_ID" "$MANTA_AGENT_LAUNCH_TOKEN" "$MANTA_WORKTREE_ID" "$MANTA_AGENT_HOOK_ENV" "$MANTA_AGENT_HOOK_VERSION" | base64 | tr -d '\\n'`

/** Defines the pane's file in the endpoint's metadata cache: `manta_hook_cache_file` names it,
 *  `manta_hook_cache_read` reads its two lines (packed header, agent process) and `manta_hook_cache_write`
 *  replaces it; and `manta_hook_pack_metadata`, which reuses the packed header and sibling `.curl` config
 *  while every input matches. */
export function buildPosixHookMetadataCacheLines(): string[] {
  return [
    'manta_hook_cache_file() {',
    '  manta_hook_cache_path=',
    // A stale variable must not create state for an absent Manta installation.
    '  [ -r "${MANTA_AGENT_HOOK_ENDPOINT:-}" ] || return 1',
    '  manta_hook_cache_id=$MANTA_PANE_KEY',
    // Name it like the spool file, which may sit on a Windows drive under WSL.
    '  while :; do case "$manta_hook_cache_id" in *[/:]*) manta_hook_cache_id="${manta_hook_cache_id%%[/:]*}_${manta_hook_cache_id#*[/:]}" ;; *) break ;; esac; done',
    `  manta_hook_cache_path="\${MANTA_AGENT_HOOK_ENDPOINT%/*}/${AGENT_HOOK_METADATA_CACHE_DIR}/pane-$manta_hook_cache_id"`,
    '}',
    // Older scripts read only the first line, and rewrite the file without the second.
    'manta_hook_cache_read() {',
    '  manta_hook_cache_line= manta_hook_cache_agent=',
    '  [ -r "$manta_hook_cache_path" ] || return 0',
    '  { IFS= read -r manta_hook_cache_line; IFS= read -r manta_hook_cache_agent; } 2>/dev/null < "$manta_hook_cache_path"',
    '}',
    'manta_hook_cache_write() {',
    '  [ -d "${1%/*}" ] || mkdir -m 700 "${1%/*}" 2>/dev/null || return 0',
    '  umask 077',
    // Rename so a concurrent event never reads half a line; a failed write must not leave the old lines.
    // `true`, not `:`: a failed redirect on a special builtin exits a POSIX shell.
    `  printf '%s\\n' "$2" \${3:+"$3"} 2>/dev/null > "$1.$$" && mv -f "$1.$$" "$1" 2>/dev/null || { true 2>/dev/null > "$1"; [ ! -e "$1.$$" ] || rm -f "$1.$$" 2>/dev/null; }`,
    '}',
    'manta_hook_meta_curl_write() {',
    '  [ -d "${1%/*}" ] || mkdir -m 700 "${1%/*}" 2>/dev/null || return 1',
    '  umask 077',
    // Keep packed metadata (which embeds launchToken) in an owner-only curl config off argv.
    `  printf 'header = "X-Manta-Agent-Hook-Meta: %s"\\n' "$2" 2>/dev/null > "$1.curl.$$" && mv -f "$1.curl.$$" "$1.curl" 2>/dev/null || { rm -f "$1.curl" "$1.curl.$$" 2>/dev/null; return 1; }`,
    '}',
    'manta_hook_pack_metadata() {',
    // Length prefixes keep different inputs from forming the same key.
    '  manta_hook_meta_key="${#MANTA_PANE_KEY}:$MANTA_PANE_KEY ${#MANTA_TAB_ID}:$MANTA_TAB_ID ${#MANTA_AGENT_LAUNCH_TOKEN}:$MANTA_AGENT_LAUNCH_TOKEN ${#MANTA_WORKTREE_ID}:$MANTA_WORKTREE_ID ${#MANTA_AGENT_HOOK_ENV}:$MANTA_AGENT_HOOK_ENV ${#MANTA_AGENT_HOOK_VERSION}:$MANTA_AGENT_HOOK_VERSION"',
    '  manta_hook_meta_file= manta_hook_meta_curl= manta_hook_cache_agent=',
    '  if manta_hook_cache_file; then',
    '    manta_hook_meta_file=$manta_hook_cache_path',
    '    manta_hook_cache_read',
    '    manta_hook_metadata=${manta_hook_cache_line%% *}',
    '    if [ -n "$manta_hook_metadata" ] && [ "${manta_hook_cache_line#* }" = "$manta_hook_meta_key" ]; then',
    '      manta_hook_meta_curl_line=',
    '      [ ! -r "$manta_hook_meta_file.curl" ] || { IFS= read -r manta_hook_meta_curl_line; } 2>/dev/null < "$manta_hook_meta_file.curl"',
    '      if [ "$manta_hook_meta_curl_line" = "header = \\"X-Manta-Agent-Hook-Meta: $manta_hook_metadata\\"" ] || manta_hook_meta_curl_write "$manta_hook_meta_file" "$manta_hook_metadata"; then',
    '        manta_hook_meta_curl="$manta_hook_meta_file.curl"',
    '      fi',
    '      return 0',
    '    fi',
    '  fi',
    `  manta_hook_metadata=$(${PACK_HOOK_METADATA}) && [ -n "$manta_hook_metadata" ] || return 1`,
    '  if [ -n "$manta_hook_meta_file" ]; then',
    // Write .curl before the cache key so a concurrent hit on the new key never observes an older .curl.
    '    if manta_hook_meta_curl_write "$manta_hook_meta_file" "$manta_hook_metadata"; then',
    '      manta_hook_meta_curl="$manta_hook_meta_file.curl"',
    '    fi',
    '    manta_hook_cache_write "$manta_hook_meta_file" "$manta_hook_metadata $manta_hook_meta_key" "$manta_hook_cache_agent"',
    '  fi',
    '  return 0',
    '}'
  ]
}

type PosixAgentHookPostOptions = {
  curlCommand?: string
  indent?: string
  decisionHeaderVar?: string
  /** Take the header from `buildPosixHookMetadataCacheLines` instead of packing it every event. */
  cachedMetadata?: boolean
  /** Convert -K config paths via wslpath when curlCommand may resolve to Windows curl.exe under WSL. */
  windowsCurlFallback?: boolean
}

export function buildPosixAgentHookPostCommand(
  source: AgentHookSource,
  options: PosixAgentHookPostOptions = {}
): string[] {
  const rawCurlCommand = options.curlCommand ?? 'curl'
  const curlCommand = posixCurlCommand(rawCurlCommand)
  const indent = options.indent ?? '  '
  // Only Claude's and Codex's scripts capture this; the host checks the attachment before trusting it.
  const tmux = source === 'claude' || source === 'codex'
  // Names the decision format the script prints; absent, Manta never waits on plugins.
  const decisionLine = options.decisionHeaderVar
    ? `-H "X-Manta-Hook-Decision: \${${options.decisionHeaderVar}:-}" \\`
    : null
  const url = `"http://127.0.0.1:\${MANTA_AGENT_HOOK_PORT}/hook/${source}"`
  const packMetadata = options.cachedMetadata
    ? ['  manta_hook_pack_metadata && {']
    : [`  manta_hook_metadata=$(${PACK_HOOK_METADATA}) &&`, '  [ -n "$manta_hook_metadata" ] && {']

  const rawJsonInvoke = (
    cfgFlags: readonly string[],
    lineIndent: string,
    prefix = '',
    suffix = ''
  ): string[] => [
    `${lineIndent}${prefix}printf '%s' "$payload" | ${curlCommand} -sS -X POST ${url} \\`,
    `${lineIndent}${indent}--connect-timeout "\${connect_timeout:-0.5}" --max-time "\${max_time:-1.5}" \\`,
    `${lineIndent}${indent}--noproxy "127.0.0.1" \\`,
    ...cfgFlags.map((flag) => `${lineIndent}${indent}${flag} \\`),
    `${lineIndent}${indent}-H "Content-Type: application/json" \\`,
    `${lineIndent}${indent}-H "X-Manta-Agent-Hook-Meta-Encoding: base64" \\`,
    `${lineIndent}${indent}-H "X-Manta-Agent-Process: \${manta_agent_process:-}" \\`,
    ...(tmux ? [`${lineIndent}${indent}-H "X-Manta-Tmux-Pane: \${manta_tmux_pane:-}" \\`] : []),
    ...(decisionLine ? [`${lineIndent}${indent}${decisionLine}`] : []),
    `${lineIndent}${indent}--data-binary @-${suffix}`
  ]

  const formInvoke = (
    cfgFlags: readonly string[],
    lineIndent: string,
    prefix = '',
    suffix = ''
  ): string[] => [
    `${lineIndent}${prefix}printf '%s' "$payload" | ${curlCommand} -sS -X POST ${url} \\`,
    `${lineIndent}${indent}--connect-timeout "\${connect_timeout:-0.5}" --max-time "\${max_time:-1.5}" \\`,
    `${lineIndent}${indent}--noproxy "127.0.0.1" \\`,
    ...cfgFlags.map((flag) => `${lineIndent}${indent}${flag} \\`),
    `${lineIndent}${indent}-H "Content-Type: application/x-www-form-urlencoded" \\`,
    ...(decisionLine ? [`${lineIndent}${indent}${decisionLine}`] : []),
    `${lineIndent}${indent}--data-urlencode "paneKey=\${MANTA_PANE_KEY}" \\`,
    `${lineIndent}${indent}--data-urlencode "tabId=\${MANTA_TAB_ID}" \\`,
    `${lineIndent}${indent}--data-urlencode "worktreeId=\${MANTA_WORKTREE_ID}" \\`,
    `${lineIndent}${indent}--data-urlencode "env=\${MANTA_AGENT_HOOK_ENV}" \\`,
    `${lineIndent}${indent}--data-urlencode "version=\${MANTA_AGENT_HOOK_VERSION}" \\`,
    `${lineIndent}${indent}--data-urlencode "agentProcess=\${manta_agent_process:-}" \\`,
    ...(tmux ? [`${lineIndent}${indent}--data-urlencode "tmuxPane=\${manta_tmux_pane:-}" \\`] : []),
    `${lineIndent}${indent}--data-urlencode "payload@-"${suffix}`
  ]

  const rawJsonWindowsBranch = options.windowsCurlFallback
    ? [
        `    case ${rawCurlCommand} in`,
        '      (*.exe)',
        '        manta_win_tok_cfg= manta_win_meta_cfg= manta_win_tmp_cfg=',
        '        [ -z "$manta_hook_token_cfg" ] || manta_win_tok_cfg=$(wslpath -w "$manta_hook_token_cfg" 2>/dev/null || true)',
        '        [ -z "${manta_hook_meta_curl:-}" ] || [ ! -r "$manta_hook_meta_curl" ] || manta_win_meta_cfg=$(wslpath -w "$manta_hook_meta_curl" 2>/dev/null || true)',
        '        if [ -n "$manta_win_tok_cfg" ] && [ -n "$manta_win_meta_cfg" ]; then',
        ...rawJsonInvoke(['-K "$manta_win_tok_cfg"', '-K "$manta_win_meta_cfg"'], '          '),
        '        else',
        ...escapeCurlConfigValueLines('manta_curl_tok', '"$MANTA_AGENT_HOOK_TOKEN"', '          '),
        '          umask 077',
        '          manta_win_tmp_cfg=$(mktemp "${TMPDIR:-/tmp}/.manta-hook-curl.XXXXXX" 2>/dev/null) &&',
        `          printf 'header = "X-Manta-Agent-Hook-Token: %s"\\nheader = "X-Manta-Agent-Hook-Meta: %s"\\n' "$manta_curl_tok" "$manta_hook_metadata" > "$manta_win_tmp_cfg" 2>/dev/null &&`,
        '          manta_win_tmp_path=$(wslpath -w "$manta_win_tmp_cfg" 2>/dev/null) &&',
        ...rawJsonInvoke(['-K "$manta_win_tmp_path"'], '          '),
        '          manta_win_rc=$?',
        '          [ -z "$manta_win_tmp_cfg" ] || rm -f "$manta_win_tmp_cfg" 2>/dev/null || :',
        '          (exit "$manta_win_rc")',
        '        fi',
        '        ;;',
        '      (*)'
      ]
    : []

  const rawJsonPosixIndent = options.windowsCurlFallback ? '        ' : '    '
  const rawJsonPosixBody = options.cachedMetadata
    ? [
        `${rawJsonPosixIndent}if [ -n "$manta_hook_token_cfg" ] && [ -n "\${manta_hook_meta_curl:-}" ] && [ -r "$manta_hook_meta_curl" ]; then`,
        ...rawJsonInvoke(
          ['-K "$manta_hook_token_cfg"', '-K "$manta_hook_meta_curl"'],
          `${rawJsonPosixIndent}  `
        ),
        `${rawJsonPosixIndent}else`,
        resolveCurlFdLine(`${rawJsonPosixIndent}  `),
        ...escapeCurlConfigValueLines(
          'manta_curl_tok',
          '"$MANTA_AGENT_HOOK_TOKEN"',
          `${rawJsonPosixIndent}  `
        ),
        ...rawJsonInvoke(
          ['-K "$manta_curl_fd"'],
          `${rawJsonPosixIndent}  `,
          `printf 'header = "X-Manta-Agent-Hook-Token: %s"\\nheader = "X-Manta-Agent-Hook-Meta: %s"\\n' "$manta_curl_tok" "$manta_hook_metadata" | { `,
          '; } 3<&0'
        ),
        `${rawJsonPosixIndent}fi`
      ]
    : [
        resolveCurlFdLine(rawJsonPosixIndent),
        ...escapeCurlConfigValueLines(
          'manta_curl_tok',
          '"$MANTA_AGENT_HOOK_TOKEN"',
          rawJsonPosixIndent
        ),
        ...rawJsonInvoke(
          ['-K "$manta_curl_fd"'],
          rawJsonPosixIndent,
          `printf 'header = "X-Manta-Agent-Hook-Token: %s"\\nheader = "X-Manta-Agent-Hook-Meta: %s"\\n' "$manta_curl_tok" "$manta_hook_metadata" | { `,
          '; } 3<&0'
        )
      ]

  const formWindowsBranch = options.windowsCurlFallback
    ? [
        `  case ${rawCurlCommand} in`,
        '    (*.exe)',
        ...escapeCurlConfigValueLines('manta_curl_tok', '"$MANTA_AGENT_HOOK_TOKEN"', '      '),
        ...escapeCurlConfigValueLines(
          'manta_curl_launch',
          '"${MANTA_AGENT_LAUNCH_TOKEN:-}"',
          '      '
        ),
        '      umask 077',
        '      manta_win_tmp_cfg=$(mktemp "${TMPDIR:-/tmp}/.manta-hook-curl.XXXXXX" 2>/dev/null) &&',
        `      printf 'header = "X-Manta-Agent-Hook-Token: %s"\\ndata-urlencode = "launchToken=%s"\\n' "$manta_curl_tok" "$manta_curl_launch" > "$manta_win_tmp_cfg" 2>/dev/null &&`,
        '      manta_win_tmp_path=$(wslpath -w "$manta_win_tmp_cfg" 2>/dev/null) &&',
        ...formInvoke(['-K "$manta_win_tmp_path"'], '      '),
        '      manta_win_rc=$?',
        '      [ -z "$manta_win_tmp_cfg" ] || rm -f "$manta_win_tmp_cfg" 2>/dev/null || :',
        '      (exit "$manta_win_rc")',
        '      ;;',
        '    (*)'
      ]
    : []

  const formPosixIndent = options.windowsCurlFallback ? '      ' : '  '
  const formPosixBody = [
    resolveCurlFdLine(formPosixIndent),
    ...escapeCurlConfigValueLines('manta_curl_tok', '"$MANTA_AGENT_HOOK_TOKEN"', formPosixIndent),
    ...escapeCurlConfigValueLines(
      'manta_curl_launch',
      '"${MANTA_AGENT_LAUNCH_TOKEN:-}"',
      formPosixIndent
    ),
    ...formInvoke(
      ['-K "$manta_curl_fd"'],
      formPosixIndent,
      `printf 'header = "X-Manta-Agent-Hook-Token: %s"\\ndata-urlencode = "launchToken=%s"\\n' "$manta_curl_tok" "$manta_curl_launch" | { `,
      '; } 3<&0'
    )
  ]

  return [
    `if [ "\${MANTA_AGENT_HOOK_TRANSPORT:-}" = "${MANTA_HOOK_RAW_JSON_TRANSPORT}" ] && command -v base64 >/dev/null 2>&1 && command -v tr >/dev/null 2>&1; then`,
    ...packMetadata,
    ...(options.cachedMetadata || options.windowsCurlFallback
      ? resolveEndpointCurlConfigLines('    ')
      : []),
    ...rawJsonWindowsBranch,
    ...rawJsonPosixBody,
    ...(options.windowsCurlFallback ? ['        ;;', '    esac'] : []),
    '  }',
    'else',
    ...formWindowsBranch,
    ...formPosixBody,
    ...(options.windowsCurlFallback ? ['      ;;', '  esac'] : []),
    'fi'
  ]
}
