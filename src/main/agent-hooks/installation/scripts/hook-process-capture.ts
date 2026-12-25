/** Capture before Manta inserts its managed-script shell. */
export const HOOK_PARENT_CAPTURE = 'MANTA_HOOK_AGENT_PID="${PPID:-}"; export MANTA_HOOK_AGENT_PID; '

const DARWIN_PS_CAPTURE = [
  '    manta_agent_cmdline=$(exec /bin/ps -p "$manta_agent_pid" -o ppid=,args= 2>/dev/null)',
  '    manta_agent_cmdline=${manta_agent_cmdline#"${manta_agent_cmdline%%[! ]*}"}',
  '    manta_agent_ppid=${manta_agent_cmdline%% *}',
  '    manta_agent_cmdline=${manta_agent_cmdline#* }',
  '    manta_agent_cmdline=${manta_agent_cmdline#"${manta_agent_cmdline%%[! ]*}"}',
  // Match the shell on argv[0] only: an agent's prompt in its args can quote this wrapper.
  '    case "${manta_agent_cmdline%% *}" in sh|*/sh|dash|*/dash|bash|*/bash|zsh|*/zsh)',
  '      case "$manta_agent_cmdline" in *MANTA_HOOK_AGENT_PID=*)',
  '        case "$manta_agent_ppid" in ""|0|1|*[!0-9]*) ;; *) manta_agent_pid=$manta_agent_ppid ;; esac ;; esac ;; esac',
  // Match the host probe's timezone when comparing local-time lstart strings.
  '    manta_agent_start=$(TZ=UTC0 LC_ALL=C exec /bin/ps -p "$manta_agent_pid" -o lstart= 2>/dev/null)',
  '    manta_agent_start=${manta_agent_start#"${manta_agent_start%%[! ]*}"}',
  '    manta_agent_start=${manta_agent_start%"${manta_agent_start##*[! ]}"}',
  '    [ -z "$manta_agent_start" ] || manta_agent_process="{\\"pid\\":$manta_agent_pid,\\"platform\\":\\"darwin\\",\\"startTime\\":\\"$manta_agent_start\\"}"'
]

/** Linux reads /proc; macOS needs ps. With `reuseOnToolEvents`, a tool event (`manta_hook_tool_event`, set by
 *  the hook script) takes the pane's last ps answer for the same PID and launch; every other event asks ps
 *  again (Claude sends SessionStart first and Antigravity sends PreInvocation first), so a reused PID never
 *  inherits an old answer. Needs `buildPosixHookMetadataCacheLines` first. */
export function buildHookProcessCapture(
  options: { reuseOnToolEvents?: boolean; createCacheFile?: boolean } = {}
): string[] {
  const writeGuard = options.createCacheFile
    ? '[ -z "$manta_agent_cache" ] || { [ ! -f "$manta_agent_cache" ] && [ -z "$manta_agent_record" ]; }'
    : '[ ! -f "$manta_agent_cache" ]'
  const darwin = options.reuseOnToolEvents
    ? [
        '    manta_agent_cache= manta_agent_cached= manta_agent_header= manta_agent_key="$manta_agent_pid ${#MANTA_AGENT_LAUNCH_TOKEN}:${MANTA_AGENT_LAUNCH_TOKEN:-}"',
        // The pane's header cache file holds the record as its second line.
        '    if manta_hook_cache_file; then',
        '      manta_agent_cache=$manta_hook_cache_path',
        '      manta_hook_cache_read',
        '      manta_agent_header=$manta_hook_cache_line manta_agent_cached=$manta_hook_cache_agent',
        '    fi',
        `    case "\${manta_hook_tool_event:-}:$manta_agent_cached" in "1:$manta_agent_key {\\"pid\\":$manta_agent_pid,\\"platform\\":\\"darwin\\",\\"startTime\\":\\""?*'"}') manta_agent_process=\${manta_agent_cached#"$manta_agent_key "} ;; esac`,
        '    if [ -z "$manta_agent_process" ]; then',
        ...DARWIN_PS_CAPTURE.map((line) => `  ${line}`),
        // Only the hook's own caller (an unwrapped shell's PID is new on every run), and never over another
        // live agent sharing the pane, which would evict it on every switch.
        '      manta_agent_owner=${manta_agent_cached%% *}',
        '      case "$manta_agent_owner" in ""|*[!0-9]*|"$manta_agent_pid") ;; *) ! kill -0 "$manta_agent_owner" 2>/dev/null || manta_agent_cache= ;; esac',
        // A failed ps empties the record, so a later tool event can't reuse another process's answer.
        '      manta_agent_record=${manta_agent_process:+"$manta_agent_key $manta_agent_process"}',
        `      ${writeGuard} || [ "$manta_agent_pid" != "\${MANTA_HOOK_AGENT_PID:-}" ] || [ "$manta_agent_cached" = "$manta_agent_record" ] || manta_hook_cache_write "$manta_agent_cache" "$manta_agent_header" "$manta_agent_record"`,
        '    fi'
      ]
    : DARWIN_PS_CAPTURE
  return [
    'manta_agent_process= manta_agent_pid="${MANTA_HOOK_AGENT_PID:-}"',
    // Field 2 after the command name is ppid; field 20 is the start time in clock ticks since boot.
    'manta_agent_stat_fields() { manta_agent_ppid=${2-}; manta_agent_start=${20-}; }',
    '[ -z "${MANTA_PANE_KEY:-}" ] || case "$manta_agent_pid" in ""|*[!0-9]*) ;; *)',
    '  if [ -r "/proc/$manta_agent_pid/stat" ]; then',
    '    manta_agent_stat= manta_agent_line= manta_agent_boot= manta_agent_start= manta_agent_ppid= manta_agent_cmdline=',
    // Read to EOF: a command name may contain a newline, and the strip below takes the last ") ".
    '    while IFS= read -r manta_agent_line || [ -n "$manta_agent_line" ]; do manta_agent_stat="$manta_agent_stat$manta_agent_line "; manta_agent_line=; done 2>/dev/null < "/proc/$manta_agent_pid/stat"',
    '    manta_agent_stat_fields ${manta_agent_stat##*) }',
    // agy runs hooks via `sh -c`; a shell that forks for it leaves $PPID on that short-lived wrapper.
    '    case "${manta_agent_stat%%) *}" in *" (sh"|*" (dash"|*" (bash"|*" (zsh")',
    '      while IFS= read -r manta_agent_line || [ -n "$manta_agent_line" ]; do manta_agent_cmdline="$manta_agent_cmdline$manta_agent_line "; manta_agent_line=; done 2>/dev/null < "/proc/$manta_agent_pid/cmdline"',
    '      case "$manta_agent_cmdline" in *MANTA_HOOK_AGENT_PID=*)',
    '        case "$manta_agent_ppid" in ""|0|1|*[!0-9]*) ;; *)',
    '          if [ -r "/proc/$manta_agent_ppid/stat" ]; then',
    '            manta_agent_pid=$manta_agent_ppid manta_agent_stat= manta_agent_line= manta_agent_start=',
    '            while IFS= read -r manta_agent_line || [ -n "$manta_agent_line" ]; do manta_agent_stat="$manta_agent_stat$manta_agent_line "; manta_agent_line=; done 2>/dev/null < "/proc/$manta_agent_pid/stat"',
    '            manta_agent_stat_fields ${manta_agent_stat##*) }',
    '          fi ;; esac ;; esac ;; esac',
    '    IFS= read -r manta_agent_boot 2>/dev/null < /proc/sys/kernel/random/boot_id',
    '    case "$manta_agent_start" in ""|*[!0-9]*) ;; *)',
    '      [ -z "$manta_agent_boot" ] || manta_agent_process="{\\"pid\\":$manta_agent_pid,\\"platform\\":\\"linux\\",\\"startTime\\":\\"$manta_agent_boot:$manta_agent_start\\"}" ;; esac',
    // Bash sets OSTYPE on macOS; other shells still ask uname.
    '  elif case "${OSTYPE-}" in darwin*) ;; *) [ "$(uname -s 2>/dev/null)" = Darwin ] ;; esac; then',
    ...darwin,
    '  fi ;;',
    'esac',
    ...buildHookTmuxPaneCapture()
  ]
}

/** A tmux pane's own server, socket and pane id: a hook from inside tmux names a conversation its
 *  server, not the Manta pane, keeps alive; also a lookup hint for the host's attachment check. */
export function buildHookTmuxPaneCapture(): string[] {
  return [
    'manta_tmux_pane=',
    'case "${TMUX_PANE:-}" in %[0-9]*) [ -z "${TMUX:-}" ] || manta_tmux_pane="$TMUX_PANE ${TMUX%,*,*}" ;; esac',
    '[ "$manta_tmux_pane" != "${MANTA_INHERITED_TMUX:-}" ] || manta_tmux_pane='
  ]
}
