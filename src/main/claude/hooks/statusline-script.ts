import {
  WINDOWS_CLAUDE_BACKGROUND_JOB_GUARD,
  buildPosixClaudeBackgroundJobGuardLines
} from '../../agent-hooks/installation/scripts/claude-background-job-guard'
import { buildPosixFormHookPostCommand } from '../../agent-hooks/installation/scripts/hook-post-command'
import {
  buildPosixPaneEarlyExitCommand,
  buildWindowsCmdPaneEarlyExitLine,
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  WINDOWS_HOOK_STDIN_READER
} from '../../agent-hooks/installation/scripts/hook-stdin-contract'
import {
  CLAUDE_STATUSLINE_MIN_POST_INTERVAL_SECONDS,
  CLAUDE_STATUSLINE_PATHNAME
} from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { wrapWindowsDirectCmdHookCommand } from '../../agent-hooks/installation/commands/windows-direct-cmd-hook-command'
import { getManagedCommand } from './hook-settings'

const STATUSLINE_CLEANUP_LABEL = 'manta_statusline_cleanup'
const STATUSLINE_PROBE_LABEL = 'manta_statusline_probe'

// PowerShell needs a bare safe path; unsafe paths keep runtime HOME to avoid per-tick PowerShell spawns.
export function getManagedStatusLineCommand(scriptPath: string): string {
  return (
    (process.platform === 'win32' ? wrapWindowsDirectCmdHookCommand(scriptPath) : null) ??
    getManagedCommand(scriptPath)
  )
}

// Forward live usage without OAuth polling; emit no stdout to preserve the terminal statusline.
export function getManagedStatusLineScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      // Endpoint refresh never sets the pane key, so this guard precedes background checks and stdin capture.
      buildWindowsCmdPaneEarlyExitLine(),
      WINDOWS_CLAUDE_BACKGROUND_JOB_GUARD,
      // UUID suffixes and sanitized legacy delimiters keep filenames safe.
      'set "MANTA_STATUSLINE_PANE_ID=%MANTA_PANE_KEY:~-36%"',
      'set "MANTA_STATUSLINE_PANE_ID=%MANTA_STATUSLINE_PANE_ID::=_%"',
      // Buffer before spawning curl; per-pane names avoid same-second %RANDOM% collisions.
      'set "MANTA_STATUSLINE_PAYLOAD_FILE=%TEMP%\\manta-claude-statusline-%MANTA_STATUSLINE_PANE_ID%.tmp"',
      `${WINDOWS_HOOK_STDIN_READER} >"%MANTA_STATUSLINE_PAYLOAD_FILE%" 2>nul`,
      // Builtin throttling avoids findstr and curl spawns on streaming ticks.
      'set "MANTA_STATUSLINE_STAMP_FILE=%TEMP%\\manta-claude-statusline-last-%MANTA_STATUSLINE_PANE_ID%.tmp"',
      'set "MANTA_STATUSLINE_NOW="',
      'set "MANTA_STATUSLINE_TIME=%TIME: =0%"',
      'for /f "tokens=1-3 delims=:.," %%a in ("%MANTA_STATUSLINE_TIME%") do set /a "MANTA_STATUSLINE_NOW=(1%%a %% 100)*3600+(1%%b %% 100)*60+(1%%c %% 100)" 2>nul',
      'set "MANTA_STATUSLINE_LAST="',
      'set "MANTA_STATUSLINE_ELAPSED="',
      'if exist "%MANTA_STATUSLINE_STAMP_FILE%" set /p MANTA_STATUSLINE_LAST=<"%MANTA_STATUSLINE_STAMP_FILE%"',
      'if defined MANTA_STATUSLINE_LAST for /f "delims=0123456789" %%d in ("%MANTA_STATUSLINE_LAST%") do set "MANTA_STATUSLINE_LAST="',
      'if defined MANTA_STATUSLINE_NOW if defined MANTA_STATUSLINE_LAST set /a "MANTA_STATUSLINE_ELAPSED=MANTA_STATUSLINE_NOW-MANTA_STATUSLINE_LAST" 2>nul',
      `if not defined MANTA_STATUSLINE_ELAPSED goto :${STATUSLINE_PROBE_LABEL}`,
      `if %MANTA_STATUSLINE_ELAPSED% GEQ 0 if %MANTA_STATUSLINE_ELAPSED% LSS ${CLAUDE_STATUSLINE_MIN_POST_INTERVAL_SECONDS} goto :${STATUSLINE_CLEANUP_LABEL}`,
      `:${STATUSLINE_PROBE_LABEL}`,
      // Non-subscriber payloads lack rate_limits; skip their endpoint lookup and curl spawn.
      // Escaped quotes match the JSON key, avoiding false matches in paths.
      '"%SystemRoot%\\System32\\findstr.exe" /c:\\"rate_limits\\" "%MANTA_STATUSLINE_PAYLOAD_FILE%" >nul 2>nul',
      `if errorlevel 1 goto :${STATUSLINE_CLEANUP_LABEL}`,
      // Refresh stale endpoint coordinates after Manta restarts, falling back to PTY env.
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      `if "%MANTA_AGENT_HOOK_PORT%"=="" goto :${STATUSLINE_CLEANUP_LABEL}`,
      `if "%MANTA_AGENT_HOOK_TOKEN%"=="" goto :${STATUSLINE_CLEANUP_LABEL}`,
      // Stamp only eligible posts so skipped ticks never postpone the next post.
      'if defined MANTA_STATUSLINE_NOW (>"%MANTA_STATUSLINE_STAMP_FILE%" echo %MANTA_STATUSLINE_NOW%)',
      // An always-defined field posts empty configDir when unset, rather than a literal %VAR%.
      'set "MANTA_STATUSLINE_CONFIG_DIR_FIELD=configDir="',
      'if defined CLAUDE_CONFIG_DIR set "MANTA_STATUSLINE_CONFIG_DIR_FIELD=configDir=%CLAUDE_CONFIG_DIR%"',
      'set "MANTA_HOOK_CURL_CFG="',
      'if defined MANTA_AGENT_HOOK_CURL_CONFIG if exist "%MANTA_AGENT_HOOK_CURL_CONFIG%" set "MANTA_HOOK_CURL_CFG=%MANTA_AGENT_HOOK_CURL_CONFIG%"',
      'if defined MANTA_HOOK_CURL_CFG (',
      [
        '  "%SystemRoot%\\System32\\curl.exe" -sS -X POST',
        `"http://127.0.0.1:%MANTA_AGENT_HOOK_PORT%${CLAUDE_STATUSLINE_PATHNAME}"`,
        '--connect-timeout 0.5 --max-time 1.5 --noproxy "127.0.0.1"',
        '-H "Content-Type: application/x-www-form-urlencoded"',
        '-K "%MANTA_HOOK_CURL_CFG%"',
        '--data-urlencode "paneKey=%MANTA_PANE_KEY%"',
        '--data-urlencode "%MANTA_STATUSLINE_CONFIG_DIR_FIELD%"',
        '--data-urlencode "env=%MANTA_AGENT_HOOK_ENV%"',
        '--data-urlencode "version=%MANTA_AGENT_HOOK_VERSION%"',
        '--data-urlencode "payload@%MANTA_STATUSLINE_PAYLOAD_FILE%"',
        '>nul 2>&1'
      ].join(' '),
      ') else (',
      [
        '  "%SystemRoot%\\System32\\curl.exe" -sS -X POST',
        `"http://127.0.0.1:%MANTA_AGENT_HOOK_PORT%${CLAUDE_STATUSLINE_PATHNAME}"`,
        '--connect-timeout 0.5 --max-time 1.5 --noproxy "127.0.0.1"',
        '-H "Content-Type: application/x-www-form-urlencoded"',
        '-H "X-Manta-Agent-Hook-Token: %MANTA_AGENT_HOOK_TOKEN%"',
        '--data-urlencode "paneKey=%MANTA_PANE_KEY%"',
        '--data-urlencode "%MANTA_STATUSLINE_CONFIG_DIR_FIELD%"',
        '--data-urlencode "env=%MANTA_AGENT_HOOK_ENV%"',
        '--data-urlencode "version=%MANTA_AGENT_HOOK_VERSION%"',
        '--data-urlencode "payload@%MANTA_STATUSLINE_PAYLOAD_FILE%"',
        '>nul 2>&1'
      ].join(' '),
      ')',
      `:${STATUSLINE_CLEANUP_LABEL}`,
      'del "%MANTA_STATUSLINE_PAYLOAD_FILE%" >nul 2>nul',
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    buildPosixPaneEarlyExitCommand(),
    // Builtin capture avoids per-tick cat spawns.
    'payload=',
    'while IFS= read -r manta_statusline_line || [ -n "$manta_statusline_line" ]; do',
    '  payload="${payload}${manta_statusline_line}\n"',
    'done',
    'payload=${payload%?}',
    'if [ -z "$payload" ]; then',
    '  exit 0',
    'fi',
    ...buildPosixClaudeBackgroundJobGuardLines(),
    // Non-subscriber payloads lack rate_limits; avoid spawning curl for them.
    'case "$payload" in',
    '  *\'"rate_limits"\'*) ;;',
    '  *) exit 0 ;;',
    'esac',
    'if [ -n "$MANTA_AGENT_HOOK_ENDPOINT" ] && [ -r "$MANTA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$MANTA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$MANTA_AGENT_HOOK_PORT" ] || [ -z "$MANTA_AGENT_HOOK_TOKEN" ] || [ -z "$MANTA_PANE_KEY" ]; then',
    '  exit 0',
    'fi',
    // The stable leaf UUID excludes path-unsafe and overlong tab IDs.
    'manta_statusline_pane_id=${MANTA_PANE_KEY##*:}',
    // Legacy numeric leaf IDs were tab-local; include a safe tab ID to isolate their stamps.
    'case "$manta_statusline_pane_id" in',
    "  ''|*[!0-9]*) ;;",
    '  *)',
    '    manta_statusline_tab_id=${MANTA_PANE_KEY%:*}',
    '    case "$manta_statusline_tab_id" in',
    "      ''|*[!A-Za-z0-9._-]*) ;;",
    '      *) manta_statusline_pane_id="${manta_statusline_tab_id}_${manta_statusline_pane_id}" ;;',
    '    esac',
    '    ;;',
    'esac',
    'manta_statusline_stamp="${TMPDIR:-/tmp}/manta-claude-statusline-last-${manta_statusline_pane_id}"',
    // Use the payload clock to avoid per-tick date spawns; fall back if the schema changes.
    'manta_statusline_now=',
    'case "$payload" in',
    '  *\'"total_duration_ms"\'*)',
    '    manta_statusline_duration=${payload#*\'"total_duration_ms"\'}',
    '    manta_statusline_duration=${manta_statusline_duration#*:}',
    '    manta_statusline_duration=${manta_statusline_duration#"${manta_statusline_duration%%[![:space:]]*}"}',
    '    manta_statusline_duration=${manta_statusline_duration%%[!0-9]*}',
    '    case "$manta_statusline_duration" in',
    '      0|[1-9]|[1-9][0-9]*)',
    '        if [ "${#manta_statusline_duration}" -le 15 ]; then',
    '          manta_statusline_now=$((manta_statusline_duration / 1000))',
    '        fi',
    '        ;;',
    '    esac',
    '    ;;',
    'esac',
    'if [ -z "$manta_statusline_now" ]; then',
    '  manta_statusline_now=$(date +%s 2>/dev/null) || manta_statusline_now=',
    'fi',
    // Canonical decimals avoid fatal dash octal errors (008); malformed stamps must fail open.
    'case "$manta_statusline_now" in 0|[1-9]|[1-9][0-9]*) ;; *) manta_statusline_now= ;; esac',
    'if [ -n "$manta_statusline_now" ] && [ -f "$manta_statusline_stamp" ]; then',
    '  manta_statusline_last=',
    '  IFS= read -r manta_statusline_last <"$manta_statusline_stamp" 2>/dev/null || :',
    '  case "$manta_statusline_last" in 0|[1-9]|[1-9][0-9]*) ;; *) manta_statusline_last= ;; esac',
    '  if [ "${#manta_statusline_last}" -gt 15 ]; then manta_statusline_last=; fi',
    '  if [ -n "$manta_statusline_last" ]; then',
    '    manta_statusline_elapsed=$((manta_statusline_now - manta_statusline_last))',
    `    if [ "$manta_statusline_elapsed" -ge 0 ] && [ "$manta_statusline_elapsed" -lt ${CLAUDE_STATUSLINE_MIN_POST_INTERVAL_SECONDS} ]; then`,
    '      exit 0',
    '    fi',
    '  fi',
    'fi',
    'if [ -n "$manta_statusline_now" ]; then',
    '  printf \'%s\' "$manta_statusline_now" >"$manta_statusline_stamp" 2>/dev/null || :',
    'fi',
    ...buildPosixFormHookPostCommand({
      pathname: CLAUDE_STATUSLINE_PATHNAME,
      dataUrlencodeFields: [
        'paneKey=${MANTA_PANE_KEY}',
        'configDir=${CLAUDE_CONFIG_DIR}',
        'env=${MANTA_AGENT_HOOK_ENV}',
        'version=${MANTA_AGENT_HOOK_VERSION}'
      ],
      suffix: ' >/dev/null 2>&1 || true'
    }),
    'exit 0',
    ''
  ].join('\n')
}
