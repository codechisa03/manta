/**
 * WSL reads an active slot's liveness, readiness and pid in one guest command; SSH keeps
 * `probeActiveMantadReadiness`'s separate reads. The answers are judged exactly as those are.
 */
import type { MantadHostTarget } from '../../managed-server/install/mantad-host-transport'
import type { MantadRemoteContext } from '../../managed-server/install/mantad-remote-context'
import { mantadLivenessProbeCommand } from '../../managed-server/install/mantad-remote-launch'
import { readMantadReadinessNowCommand } from '../../managed-server/install/mantad-remote-readiness-wait'
import { execMantadRemote } from '../../managed-server/install/mantad-remote-runtime-control'
import { MANTAD_PID_FILENAME } from '../../managed-server/install/mantad-remote-host-support'
import { managedMantadInstallDir } from '../../managed-server/lifecycle/mantad-managed-runtime-context'
import {
  activeMantadReadinessFromOutput,
  assertActiveMantadLive,
  MantadActiveReadinessError
} from '../../managed-server/activation/mantad-active-readiness'
import { computeLocalMantadBuildHash } from '../../managed-server/install/mantad-local-build-hash'
import type { ServeReadiness } from '../../server/serve-readiness'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  MANTAD_WSL_DISTRO_GUID_ENV,
  MANTAD_WSL_HOST_ENV
} from '../../../shared/remote-runtime/serve-supervisor/mantad-server-launch-env'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'

const SECTION_END = '__MANTA_WSL_ACTIVE_PROBE_END__'
const WSL_HOST_LAUNCH = '__MANTA_WSL_HOST_LAUNCH__'
const OTHER_LAUNCH = '__MANTA_OTHER_LAUNCH__'

/**
 * How the serving mantad was started: by a WSL host (it carries the marker), some other way
 * (usually an SSH host pointed at the distro, #43632), or unknown when its environment is unreadable.
 */
export type WslMantadLaunchMode = 'wsl-host' | 'other' | 'unknown'

export type WslMantadLaunchFacts = {
  mode: WslMantadLaunchMode
  /** The distro registration a WSL host's launch named; null when it named none. */
  distroGuid: string | null
}

type WslContext = MantadRemoteContext<MantadHostTarget>

function pidFile(context: WslContext, fullVersion: string): string {
  return quotePosixShell(
    joinRemotePath(context.host, managedMantadInstallDir(context, fullVersion), MANTAD_PID_FILENAME)
  )
}

function pidCommand(context: WslContext, fullVersion: string): string {
  return `cat ${pidFile(context, fullVersion)} 2>/dev/null || true`
}

/**
 * The readiness file says nothing of the launch, so read the process's own environment. An
 * unreadable or empty one (another user's process, a kernel thread) prints nothing: unknown.
 */
function launchModeCommand(context: WslContext, fullVersion: string): string {
  return (
    `mantad_lp=$(cat ${pidFile(context, fullVersion)} 2>/dev/null); case "$mantad_lp" in "" | *[!0-9]*) ;; ` +
    `*) mantad_le=$(tr '\\0' '\\n' 2>/dev/null < "/proc/$mantad_lp/environ"); ` +
    `if [ -n "$mantad_le" ]; then if printf '%s\\n' "$mantad_le" | ` +
    `grep -qx ${quotePosixShell(`${MANTAD_WSL_HOST_ENV}=1`)}; then echo ${WSL_HOST_LAUNCH}; ` +
    `printf '%s\\n' "$mantad_le" | grep ${quotePosixShell(`^${MANTAD_WSL_DISTRO_GUID_ENV}=`)} || true; ` +
    `else echo ${OTHER_LAUNCH}; fi; fi;; esac`
  )
}

const DISTRO_GUID_LINE = new RegExp(`^${MANTAD_WSL_DISTRO_GUID_ENV}=(\\S+)`, 'm')

function parseLaunchFacts(output: string): WslMantadLaunchFacts {
  // A pid file without its newline runs the pid and the answer together.
  const mode = output.includes(WSL_HOST_LAUNCH)
    ? 'wsl-host'
    : output.includes(OTHER_LAUNCH)
      ? 'other'
      : 'unknown'
  return { mode, distroGuid: DISTRO_GUID_LINE.exec(output)?.[1]?.toLowerCase() ?? null }
}

function parsePid(output: string): number | null {
  const pid = Number.parseInt(output, 10)
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null
}

export async function readWslMantadPid(
  context: WslContext,
  fullVersion: string,
  signal?: AbortSignal
): Promise<number | null> {
  return parsePid(
    await execCommand(context.connection, pidCommand(context, fullVersion), { signal })
  )
}

/** Each section ends with a marker on its own line; the newline before it is the probe's own. */
export function wslMantadActiveProbeCommand(context: WslContext, fullVersion: string): string {
  const installDir = managedMantadInstallDir(context, fullVersion)
  const end = `printf '\\n%s\\n' ${SECTION_END}`
  return [
    mantadLivenessProbeCommand(context.host, installDir),
    end,
    readMantadReadinessNowCommand(context.host, installDir),
    end,
    pidCommand(context, fullVersion),
    // Same section as the pid: parsePid reads only its first number.
    launchModeCommand(context, fullVersion)
  ].join('\n')
}

export async function probeWslActiveMantad(
  context: WslContext,
  localMantadDir: string,
  fullVersion: string,
  signal?: AbortSignal
): Promise<{ readiness: ServeReadiness; pid: number | null; launch: WslMantadLaunchFacts }> {
  const output = await execMantadRemote(
    { conn: context.connection, host: context.host, signal },
    wslMantadActiveProbeCommand(context, fullVersion)
  )
  const sections = output.split(`\n${SECTION_END}\n`)
  if (sections.length !== 3) {
    throw new MantadActiveReadinessError(
      'unverifiable',
      `mantad ${fullVersion} process state is unverifiable.`
    )
  }
  const [liveness = '', readiness = '', pid = ''] = sections
  const expectation = { buildHash: computeLocalMantadBuildHash(localMantadDir), fullVersion }
  assertActiveMantadLive(liveness, expectation)
  return {
    readiness: activeMantadReadinessFromOutput(context.host, readiness, expectation),
    pid: parsePid(pid),
    launch: parseLaunchFacts(pid)
  }
}
