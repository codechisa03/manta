import { ANTIGRAVITY_TUI_CONVERSATION_EVENT } from '../../shared/agent-hook-listener/providers/antigravity/antigravity-event-rules'
import { AGENT_HOOK_METADATA_CACHE_DIR } from '../../shared/agent-hook-listener/transport/agent-hook-spool'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from '../agent-hooks/installation/commands/windows-native-hook-executable'
import { buildPosixFormHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import { buildHookProcessCapture } from '../agent-hooks/installation/scripts/hook-process-capture'
import {
  buildWindowsCmdPaneEarlyExitLine,
  buildWindowsHookCoordinateGuardLines,
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND
} from '../agent-hooks/installation/scripts/hook-stdin-contract'

const ANTIGRAVITY_NATIVE_HANDLED_EXIT_CODE = 17

// Report idle TUI conversation switches (/resume, /clear) silently so agy leaves title/statusLine untouched.
export function getAntigravityTuiStateScript(
  target: 'local' | 'posix' = 'local',
  windowsRuntimePath = process.execPath
): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      buildWindowsCmdPaneEarlyExitLine(),
      `set "MANTA_ANTIGRAVITY_EVENT=${ANTIGRAVITY_TUI_CONVERSATION_EVENT}"`,
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      ...buildWindowsHookCoordinateGuardLines(),
      `if exist "%~dp0${WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME}" (`,
      `  "%~dp0${WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME}" antigravity >nul 2>nul`,
      `  if errorlevel ${ANTIGRAVITY_NATIVE_HANDLED_EXIT_CODE} if not errorlevel ${ANTIGRAVITY_NATIVE_HANDLED_EXIT_CODE + 1} exit /b 0`,
      '  if not errorlevel 0 exit /b 0',
      ')',
      'set "ELECTRON_RUN_AS_NODE=1"',
      'set "BUN_BE_BUN=1"',
      'set "BUN_OPTIONS="',
      `if not defined MANTA_AGENT_HOOK_NODE set "MANTA_AGENT_HOOK_NODE=${windowsRuntimePath.replaceAll('%', '%%')}"`,
      'pushd "%~dp0" >nul 2>nul || exit /b 0',
      '"%MANTA_AGENT_HOOK_NODE%" "%~dp0antigravity-hook-post.cjs" >nul 2>nul',
      'popd >nul 2>nul',
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    '[ -n "${MANTA_PANE_KEY:-}" ] || exit 0',
    'payload=',
    'while IFS= read -r manta_line || [ -n "$manta_line" ]; do payload="${payload}${manta_line}"; [ "${#payload}" -le 65536 ] || exit 0; done',
    'case "$payload" in *\'"agent_state":"idle"\'*|*\'"agent_state": "idle"\'*) ;; *) exit 0 ;; esac',
    'manta_conv_id=',
    'case "$payload" in *\'"conversation_id":"\'*) manta_conv_id=${payload#*\'"conversation_id":"\'} ; manta_conv_id=${manta_conv_id%%\'"\'*} ;; *\'"conversation_id": "\'*) manta_conv_id=${payload#*\'"conversation_id": "\'} ; manta_conv_id=${manta_conv_id%%\'"\'*} ;; esac',
    'case "$manta_conv_id" in [0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]-[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]-[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]-[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]-[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]) ;; *) exit 0 ;; esac',
    '[ -n "$MANTA_AGENT_HOOK_ENDPOINT" ] && [ -r "$MANTA_AGENT_HOOK_ENDPOINT" ] && . "$MANTA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    '[ -n "$MANTA_AGENT_HOOK_PORT" ] && [ -n "$MANTA_AGENT_HOOK_TOKEN" ] || exit 0',
    'manta_stamp_file=',
    'manta_stamp_val="${MANTA_AGENT_HOOK_PORT}:${MANTA_HOOK_AGENT_PID:-}:${manta_conv_id}"',
    'if [ -r "${MANTA_AGENT_HOOK_ENDPOINT:-}" ]; then',
    '  manta_stamp_id=$MANTA_PANE_KEY',
    '  while :; do case "$manta_stamp_id" in *[/:]*) manta_stamp_id="${manta_stamp_id%%[/:]*}_${manta_stamp_id#*[/:]}" ;; *) break ;; esac; done',
    '  case "$manta_stamp_id" in',
    "    ''|*[!A-Za-z0-9._-]*) ;;",
    '    *)',
    `      manta_stamp_dir="\${MANTA_AGENT_HOOK_ENDPOINT%/*}/${AGENT_HOOK_METADATA_CACHE_DIR}"`,
    '      manta_stamp_file="${manta_stamp_dir}/agy-conv-${manta_stamp_id}"',
    '      manta_stamp_prev=',
    '      [ -r "$manta_stamp_file" ] && IFS= read -r manta_stamp_prev <"$manta_stamp_file" 2>/dev/null || :',
    '      [ "$manta_stamp_prev" = "$manta_stamp_val" ] && exit 0 ;;',
    '  esac',
    'fi',
    ...buildHookProcessCapture(),
    `MANTA_ANTIGRAVITY_EVENT=${ANTIGRAVITY_TUI_CONVERSATION_EVENT}`,
    'payload="{\\"conversation_id\\":\\"${manta_conv_id}\\",\\"agent_state\\":\\"idle\\"}"',
    ...buildPosixFormHookPostCommand({
      pathname: '/hook/antigravity',
      includeLaunchToken: true,
      dataUrlencodeFields: [
        'paneKey=${MANTA_PANE_KEY}',
        'tabId=${MANTA_TAB_ID}',
        'worktreeId=${MANTA_WORKTREE_ID}',
        'env=${MANTA_AGENT_HOOK_ENV}',
        'version=${MANTA_AGENT_HOOK_VERSION}',
        'hook_event_name=${MANTA_ANTIGRAVITY_EVENT}',
        'agentProcess=${manta_agent_process}',
        'tmuxPane=${manta_tmux_pane}'
      ],
      failOnHttpError: true,
      suffix: ' >/dev/null 2>&1'
    }),
    'if [ "$?" -eq 0 ] && [ -n "$manta_stamp_file" ]; then',
    '  [ -d "$manta_stamp_dir" ] || mkdir -m 700 "$manta_stamp_dir" 2>/dev/null || :',
    '  umask 077',
    '  printf \'%s\\n\' "$manta_stamp_val" >"${manta_stamp_file}.$$" 2>/dev/null && mv -f "${manta_stamp_file}.$$" "$manta_stamp_file" 2>/dev/null || rm -f "${manta_stamp_file}.$$" 2>/dev/null',
    'fi',
    'exit 0',
    ''
  ].join('\n')
}
