// How a bot's instructions name this app's Manta CLI, and how Look around reads that name back.
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { MANTA_CLI_SHELL_LAUNCHER } from '../../shared/cli/manta-cli-display-command'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { thisAppMantaCliLauncher } from '../cli/launchers/this-app-manta-cli-launcher'
import { BOT_CLI_PREFIX, PLAIN_WORD } from './bot-look-around-shell-syntax'

// Windows shells don't expand the launcher's form.
export const BOT_MANTA_CLI = process.platform === 'win32' ? 'manta' : MANTA_CLI_SHELL_LAUNCHER

export type BotSessionPlace = Partial<
  Pick<AgentSessionRecord['location'], 'executionHostId' | 'wslDistro'>
>

/** This app's launcher when a POSIX shell takes its path as one plain word. */
function plainLauncherPath(): string | null {
  if (process.platform === 'win32' || !hasAppEnvironment()) {
    return null
  }
  const launcher = thisAppMantaCliLauncher(getAppEnvironment().getPath('userData'))
  return launcher?.startsWith('/') && PLAIN_WORD.test(launcher) ? launcher : null
}

/** Codex's command rules can't split a line whose program is quoted or expanded, so its local
 *  sessions get the plain path when there is one. */
export function botMantaCliCommand(
  agent: string | undefined,
  place: BotSessionPlace | undefined
): string {
  const local = place?.executionHostId === LOCAL_EXECUTION_HOST_ID && !place.wslDistro
  return (agent === 'codex' && local && plainLauncherPath()) || BOT_MANTA_CLI
}

/** `command` with either name a bot is given for this app's CLI read as `manta`. Any other path,
 *  however like the launcher's, stays as written. */
export function withBareMantaName(command: string): string {
  if (command.startsWith(BOT_CLI_PREFIX)) {
    return `manta ${command.slice(BOT_CLI_PREFIX.length)}`
  }
  const launcher = plainLauncherPath()
  return launcher && command.startsWith(`${launcher} `)
    ? `manta${command.slice(launcher.length)}`
    : command
}
