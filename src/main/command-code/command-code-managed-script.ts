import { buildPosixFormHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import { MANTA_AGENT_HOOKS_DISABLED_ENV } from '../../shared/agent-hook-listener/transport/agent-hook-suppression-env'
import { buildPosixScrubSafeEnvRestoreLines } from '../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { buildWindowsAgentHookPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import {
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsCmdPaneEarlyExitLine,
  buildWindowsHookCoordinateGuardLines
} from '../agent-hooks/installation/scripts/hook-stdin-contract'

export type CommandCodeManagedScriptTarget = 'local' | 'posix'

export function buildCommandCodeManagedScript(
  target: CommandCodeManagedScriptTarget = 'local'
): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      buildWindowsCmdPaneEarlyExitLine(),
      `if "%${MANTA_AGENT_HOOKS_DISABLED_ENV}%"=="1" exit /b 0`,
      // The pane may still carry a port and token from before Manta restarted.
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      'if "%MANTA_AGENT_HOOK_TOKEN%"=="" if not "%MANTA_AGENT_HOOK_PORT%"=="" call :sourceEndpointByPort',
      ...buildWindowsHookCoordinateGuardLines(),
      buildWindowsAgentHookPostCommand('command-code'),
      'exit /b 0',
      ':sourceEndpointByPort',
      'if not defined APPDATA exit /b 0',
      // CALL reparses arguments, so pass paths through variables and read the port without a child cmd.
      'set "MANTA_COMMAND_CODE_ENDPOINT_DIR=%APPDATA%\\manta-dev\\agent-hooks"',
      'call :scanEndpointDir',
      // Per-worktree profiles live one level down; FOR /R needs a literal root.
      'if not defined MANTA_AGENT_HOOK_TOKEN if exist "%APPDATA%\\manta-dev-wt" for /d %%D in ("%APPDATA%\\manta-dev-wt\\*") do (',
      '  set "MANTA_COMMAND_CODE_ENDPOINT_DIR=%%~fD\\agent-hooks"',
      '  call :scanEndpointDir',
      ')',
      'set "MANTA_COMMAND_CODE_ENDPOINT_DIR=%APPDATA%\\manta\\agent-hooks"',
      'call :scanEndpointDir',
      'exit /b 0',
      ':scanEndpointDir',
      'if defined MANTA_AGENT_HOOK_TOKEN exit /b 0',
      'if exist "%MANTA_COMMAND_CODE_ENDPOINT_DIR%" for /r "%MANTA_COMMAND_CODE_ENDPOINT_DIR%" %%F in (endpoint.cmd) do if exist "%%~fF" (',
      '  set "MANTA_COMMAND_CODE_ENDPOINT_FILE=%%~fF"',
      // A candidate can be locked or disappear between enumeration and FOR /F.
      '  call :maybeSourceEndpoint 2>nul',
      ')',
      'exit /b 0',
      ':maybeSourceEndpoint',
      'if defined MANTA_AGENT_HOOK_TOKEN exit /b 0',
      'for /f "usebackq tokens=1,* delims==" %%K in ("%MANTA_COMMAND_CODE_ENDPOINT_FILE%") do if "%%K"=="set MANTA_AGENT_HOOK_PORT" if "%%L"=="%MANTA_AGENT_HOOK_PORT%" call "%%MANTA_COMMAND_CODE_ENDPOINT_FILE%%" 2>nul',
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    // Command Code strips TOKEN-named variables from hook env; pane identity survives.
    ...buildPosixScrubSafeEnvRestoreLines(),
    ...buildPosixHookPayloadCapture(),
    `if [ "\${${MANTA_AGENT_HOOKS_DISABLED_ENV}:-}" = 1 ]; then exit 0; fi`,
    ...buildPosixHookSpoolLines('command-code'),
    '__manta_read_ancestor_var() {',
    '  __manta_name="$1"',
    '  __manta_pid="${PPID:-}"',
    '  while [ -n "$__manta_pid" ] && [ "$__manta_pid" != "0" ] && [ "$__manta_pid" != "1" ]; do',
    '    __manta_env=""',
    '    if [ -r "/proc/$__manta_pid/environ" ]; then',
    '      __manta_env=$(tr "\\000" "\\n" < "/proc/$__manta_pid/environ" 2>/dev/null)',
    '    fi',
    '    if [ -z "$__manta_env" ]; then',
    '      __manta_env=$(ps eww -p "$__manta_pid" -o command= 2>/dev/null | tr " " "\\n")',
    '    fi',
    // A scrubbed hook may recover identity, but must never cross a background launch.
    `    if printf '%s\\n' "$__manta_env" | grep -qx '${MANTA_AGENT_HOOKS_DISABLED_ENV}=1'; then return 1; fi`,
    '    __manta_value=$(printf "%s\\n" "$__manta_env" | sed -n "s/^${__manta_name}=//p" | head -n 1)',
    '    if [ -n "$__manta_value" ]; then',
    '      printf "%s\\n" "$__manta_value"',
    '      return 0',
    '    fi',
    '    __manta_pid=$(ps -o ppid= -p "$__manta_pid" 2>/dev/null | tr -d " ")',
    '  done',
    '  return 1',
    '}',
    '__manta_fill_token_from_ancestor() {',
    '  __manta_value=$(__manta_read_ancestor_var MANTA_AGENT_HOOK_TOKEN) || return 0',
    '  [ -n "$__manta_value" ] && export "MANTA_AGENT_HOOK_TOKEN=$__manta_value"',
    '}',
    '__manta_endpoint_value() {',
    '  __manta_endpoint_name="$1"',
    '  __manta_endpoint_path="$2"',
    '  sed -n "s/^${__manta_endpoint_name}=//p" "$__manta_endpoint_path" 2>/dev/null | head -n 1',
    '}',
    '__manta_fill_from_endpoint_file() {',
    '  __manta_endpoint_path="$1"',
    '  [ -r "$__manta_endpoint_path" ] || return 0',
    '  __manta_endpoint_port=$(__manta_endpoint_value MANTA_AGENT_HOOK_PORT "$__manta_endpoint_path")',
    '  if [ -n "${MANTA_AGENT_HOOK_PORT:-}" ] && [ -n "$__manta_endpoint_port" ] && [ "$__manta_endpoint_port" != "$MANTA_AGENT_HOOK_PORT" ]; then',
    '    if [ "$__manta_endpoint_path" = "${MANTA_AGENT_HOOK_ENDPOINT:-}" ]; then MANTA_AGENT_HOOK_ENDPOINT=; fi',
    '    return 0',
    '  fi',
    '  for __manta_endpoint_name in MANTA_AGENT_HOOK_PORT MANTA_AGENT_HOOK_TOKEN MANTA_AGENT_HOOK_ENV MANTA_AGENT_HOOK_VERSION; do',
    '    eval "__manta_current=\\${$__manta_endpoint_name:-}"',
    '    [ -z "$__manta_current" ] || continue',
    '    __manta_endpoint_value=$(__manta_endpoint_value "$__manta_endpoint_name" "$__manta_endpoint_path")',
    '    [ -n "$__manta_endpoint_value" ] && export "$__manta_endpoint_name=$__manta_endpoint_value"',
    '  done',
    '}',
    'if [ -n "$MANTA_AGENT_HOOK_ENDPOINT" ] && [ -r "$MANTA_AGENT_HOOK_ENDPOINT" ]; then',
    '  __manta_fill_from_endpoint_file "$MANTA_AGENT_HOOK_ENDPOINT"',
    'fi',
    '# Recover stripped token metadata by matching the preserved loopback port.',
    'if [ -z "$MANTA_AGENT_HOOK_TOKEN" ] && [ -n "$MANTA_AGENT_HOOK_PORT" ]; then',
    '  for endpoint in \\',
    '    "$HOME/Library/Application Support/manta-dev/agent-hooks"/*/endpoint.env \\',
    '    "$HOME/Library/Application Support/manta-dev/agent-hooks/endpoint.env" \\',
    '    "${XDG_CONFIG_HOME:-$HOME/.config}/manta-dev/agent-hooks"/*/endpoint.env \\',
    '    "${XDG_CONFIG_HOME:-$HOME/.config}/manta-dev/agent-hooks/endpoint.env" \\',
    '    "$HOME/Library/Application Support/manta-dev-wt"/*/agent-hooks/*/endpoint.env \\',
    '    "${XDG_CONFIG_HOME:-$HOME/.config}/manta-dev-wt"/*/agent-hooks/*/endpoint.env \\',
    '    "$HOME/Library/Application Support/manta/agent-hooks/endpoint.env" \\',
    '    "${XDG_CONFIG_HOME:-$HOME/.config}/manta/agent-hooks/endpoint.env"; do',
    '    [ -r "$endpoint" ] || continue',
    '    endpoint_port=$(sed -n "s/^MANTA_AGENT_HOOK_PORT=//p" "$endpoint" | head -n 1)',
    '    if [ "$endpoint_port" = "$MANTA_AGENT_HOOK_PORT" ]; then',
    '      __manta_fill_from_endpoint_file "$endpoint"',
    '      MANTA_AGENT_HOOK_ENDPOINT="$endpoint"',
    '      break',
    '    fi',
    '  done',
    'fi',
    // Last resort for hosts without an endpoint file: read only the token from the parent TUI.
    'if [ -z "$MANTA_AGENT_HOOK_TOKEN" ] && [ -n "$MANTA_PANE_KEY" ] && [ -n "$MANTA_AGENT_HOOK_PORT" ]; then',
    '  MANTA_AGENT_HOOK_ENDPOINT=',
    '  __manta_fill_token_from_ancestor',
    'fi',
    'if [ -z "$MANTA_AGENT_HOOK_PORT" ] || [ -z "$MANTA_AGENT_HOOK_TOKEN" ] || [ -z "$MANTA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    // Bound stalled posts and keep payloads and tokens off curl argv.
    ...buildPosixFormHookPostCommand({
      pathname: '/hook/command-code',
      includeLaunchToken: true,
      dataUrlencodeFields: [
        'paneKey=${MANTA_PANE_KEY}',
        'tabId=${MANTA_TAB_ID}',
        'worktreeId=${MANTA_WORKTREE_ID}',
        'env=${MANTA_AGENT_HOOK_ENV}',
        'version=${MANTA_AGENT_HOOK_VERSION}'
      ],
      suffix: ' >/dev/null 2>&1 || spool_hook_event'
    }),
    'exit 0',
    ''
  ].join('\n')
}
