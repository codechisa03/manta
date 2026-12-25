import { buildWindowsAgentHookPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import {
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  buildWindowsCmdPaneEarlyExitLine,
  buildWindowsHookCoordinateGuardLines
} from '../agent-hooks/installation/scripts/hook-stdin-contract'

/** Matches the envelope length cap used by the POSIX grok-hook branch. */
export const GROK_HOME_ENVELOPE_MAX_LENGTH = 4096

const WINDOWS_GROK_HOOK_POST_COMMAND = buildWindowsAgentHookPostCommand('grok', [
  '  --data-urlencode "grokHome=%MANTA_GROK_HOME%" ^'
])

/** Guard cmd substring operations with goto when GROK_HOME is unset; bound length and strip quotes before expansion. */
export function buildWindowsGrokHookScript(): string {
  return [
    '@echo off',
    // Inherited delayed expansion would consume literal ! characters in Windows paths and pane identity.
    'setlocal DisableDelayedExpansion',
    buildWindowsCmdPaneEarlyExitLine(),
    WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
    ...buildWindowsHookCoordinateGuardLines(),
    'set "MANTA_GROK_HOME="',
    'if not defined GROK_HOME goto :manta_grok_home_ready',
    `if not "%GROK_HOME:~${GROK_HOME_ENVELOPE_MAX_LENGTH},1%"=="" goto :manta_grok_home_ready`,
    // setx can store a trailing quote, which is illegal in paths and breaks cmd parsing; strip it first.
    'set "MANTA_GROK_HOME=%GROK_HOME:"=%"',
    'if not defined MANTA_GROK_HOME goto :manta_grok_home_ready',
    'if "%MANTA_GROK_HOME:~-1%"=="\\" set "MANTA_GROK_HOME=%MANTA_GROK_HOME%."',
    // Leave room for the trailing-backslash sentinel in the relay envelope.
    `if not "%MANTA_GROK_HOME:~${GROK_HOME_ENVELOPE_MAX_LENGTH},1%"=="" set "MANTA_GROK_HOME="`,
    ':manta_grok_home_ready',
    WINDOWS_GROK_HOOK_POST_COMMAND,
    'exit /b 0',
    ''
  ].join('\r\n')
}
