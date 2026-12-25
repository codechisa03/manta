// Preferred ports may belong to other runtimes; tunnel to the active slot's published bound port.
import {
  getRuntimeSshAccess,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { PRIMARY_RUNTIME_METADATA_FILE } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import {
  MANTAD_LAUNCHER_FILENAME,
  MANTAD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import { MANTAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/mantad-distribution/mantad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { MANTAD_LOCK_FILE_NAME } from '../../mantad/instance-lock/mantad-instance-lock'
import { isWindowsRemoteHost, joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import type { ServeReadiness } from '../../server/serve-readiness'
import { managedMantadInstallDir } from './mantad-managed-runtime-context'
import { resolveMantadRemoteContext, type MantadRemoteContext } from '../install/mantad-remote-context'
import {
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from '../install/mantad-remote-host-support'
import { posixSlotServerArgsMatchShellFunction } from '../install/mantad-remote-pid-marker'
import { selectMantadSlotRuntimeCommand } from '../install/mantad-remote-runtime'
import {
  parseMantadReadinessWaitOutput,
  readMantadReadinessNowCommand
} from '../install/mantad-remote-readiness-wait'
import {
  execMantadRemote,
  type MantadRemoteExecTarget
} from '../install/mantad-remote-runtime-control'
import { refreshManagedMantadSshAuthSock } from '../install/mantad-ssh-auth-sock'
import {
  MANTAD_RUNTIME_METADATA_MAX_BYTES,
  parseEndpointPort,
  parseMantadRuntimeMetadataEndpoint,
  posixMetadataIncarnationCheckShell
} from '../install/mantad-runtime-metadata-parse'
import type { MantadHostTarget, MantadHostTransport } from '../install/mantad-host-transport'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'

export { parseEndpointPort, parseMantadRuntimeMetadataEndpoint }

export type MantadTunnelPortInput = {
  environment: KnownRuntimeEnvironment
  target: SshTarget
  connection: MantadHostTransport
}

export function mantadBoundPort(readiness: Pick<ServeReadiness, 'boundEndpoint'>): number | null {
  return parseEndpointPort(readiness.boundEndpoint)
}

async function readLiveRuntimeMetadataPort(
  context: MantadRemoteContext,
  remoteInstallDir: string
): Promise<number | null> {
  if (isWindowsRemoteHost(context.host)) {
    return null
  }
  const metadataPath = quotePosixShell(
    joinRemotePath(context.host, context.userDataDir, PRIMARY_RUNTIME_METADATA_FILE)
  )
  const launcher = quotePosixShell(
    joinRemotePath(context.host, remoteInstallDir, MANTAD_LAUNCHER_FILENAME)
  )
  const server = quotePosixShell(
    joinRemotePath(context.host, remoteInstallDir, MANTAD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(context.host, remoteInstallDir, MANTAD_STANDALONE_POSIX_EXECUTABLE)
  )
  const lockPath = quotePosixShell(
    joinRemotePath(context.host, context.userDataDir, MANTAD_LOCK_FILE_NAME)
  )
  const statStampExpr =
    context.host.os === 'darwin'
      ? `stat -f "%m:%i" ${metadataPath} 2>/dev/null`
      : `stat -c "%Y:%i" ${metadataPath} 2>/dev/null`
  const incarnationCheck = posixMetadataIncarnationCheckShell(
    context.host,
    '"$mantad_mpid"',
    lockPath
  )
  // Read, validate incarnation, and emit the exact same metadata snapshot in one command so a concurrent rewrite cannot split port and PID checks.
  const probe = [
    `[ -r ${metadataPath} ] || exit 0;`,
    `mantad_st1=$(${statStampExpr}); [ -n "$mantad_st1" ] || exit 0;`,
    `mantad_raw=$(head -c ${MANTAD_RUNTIME_METADATA_MAX_BYTES + 1} ${metadataPath} 2>/dev/null) || exit 0;`,
    `mantad_st2=$(${statStampExpr}); [ "$mantad_st1" = "$mantad_st2" ] || exit 0;`,
    'mantad_mm=${mantad_st1%%:*};',
    'mantad_mpid=$(printf "%s\\n" "$mantad_raw" | sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' | head -n 1);',
    'case "$mantad_mpid" in "" | 0* | *[!0-9]* | ??????????*) exit 0 ;; esac;',
    posixProcessAliveShellFunction(),
    posixProcessArgsShellFunction(),
    `mantad_runtime=$( { ${selectMantadSlotRuntimeCommand(context.host, remoteInstallDir, '')}; } >/dev/null 2>&1 && printf "%s" "$mantad_runtime" ) || mantad_runtime=;`,
    `mantad_launcher=${launcher}; mantad_server=${server}; mantad_standalone=${standalone};`,
    posixSlotServerArgsMatchShellFunction(),
    'mantad_alive "$mantad_mpid" || exit 0;',
    'mantad_ma=$(mantad_args "$mantad_mpid") && mantad_matches_args "$mantad_ma" || exit 0;',
    incarnationCheck,
    'printf "%s\\n%s\\n" "$mantad_mpid" "$mantad_raw"'
  ].join(' ')
  const output = await execMantadRemote({ conn: context.connection, host: context.host }, probe)
  const newline = output.indexOf('\n')
  if (newline === -1) {
    return null
  }
  const validatedPid = Number(output.slice(0, newline).trim())
  const candidate = parseMantadRuntimeMetadataEndpoint(output.slice(newline + 1))
  return candidate && candidate.pid === validatedPid ? candidate.port : null
}

async function readManagedMantadSlotReadiness(
  target: MantadRemoteExecTarget & { remoteInstallDir: string }
): Promise<ServeReadiness | null> {
  const parsed = parseMantadReadinessWaitOutput(
    target.host,
    await execMantadRemote(
      target,
      readMantadReadinessNowCommand(target.host, target.remoteInstallDir)
    )
  )
  return parsed.state === 'ready' ? parsed.readiness : null
}

export async function readActiveManagedMantadReadiness(input: {
  target: MantadHostTarget
  connection: MantadHostTransport
}): Promise<ServeReadiness | null> {
  const context = await resolveMantadRemoteContext(input.target, input.connection)
  const active = context.activationRecord.active
  if (!active) {
    return null
  }
  return readManagedMantadSlotReadiness({
    conn: context.connection,
    host: context.host,
    remoteHome: context.remoteHome,
    remoteInstallDir: managedMantadInstallDir(context, active)
  })
}

async function readActiveSlotBoundPort(
  input: MantadTunnelPortInput,
  options?: { refreshSshAuthSock?: boolean }
): Promise<number | null> {
  if (!input.environment.mantadDeployment) {
    return null
  }
  const context = await resolveMantadRemoteContext(input.target, input.connection)
  if (options?.refreshSshAuthSock) {
    await refreshManagedMantadSshAuthSock(context)
  }
  const active = context.activationRecord.active
  if (!active) {
    return null
  }
  const remoteInstallDir = managedMantadInstallDir(context, active)
  // Prefer the active slot's live runtime metadata so a restarted server or stale readiness never pins an obsolete port.
  try {
    const livePort = await readLiveRuntimeMetadataPort(context, remoteInstallDir)
    if (livePort !== null) {
      return livePort
    }
  } catch {
    // Fall back to the slot readiness file when live metadata probing fails.
  }
  const readiness = await readManagedMantadSlotReadiness({
    conn: context.connection,
    host: context.host,
    remoteHome: context.remoteHome,
    remoteInstallDir
  })
  return readiness ? mantadBoundPort(readiness) : null
}

export async function resolveManagedMantadTunnelPort(input: MantadTunnelPortInput): Promise<number> {
  const access = getRuntimeSshAccess(input.environment)
  if (!access) {
    throw new Error('Managed mantad environment is missing its SSH tunnel dependency.')
  }
  try {
    return (await readActiveSlotBoundPort(input, { refreshSshAuthSock: true })) ?? access.remotePort
  } catch (error) {
    // Post-forward identity validation still detects a wrong server when falling back.
    console.warn(
      '[ssh] Could not read the managed Manta server port; trying the preferred one:',
      error
    )
    return access.remotePort
  }
}

/** Missing or unreadable published ports never justify moving an existing tunnel. */
export async function readManagedMantadPublishedPort(
  input: MantadTunnelPortInput
): Promise<number | null> {
  try {
    return await readActiveSlotBoundPort(input)
  } catch {
    return null
  }
}

/** The server key the active slot offers to new pairings; null when unpublished or unreadable. */
export async function readManagedMantadPublishedKey(
  input: MantadTunnelPortInput
): Promise<string | null> {
  if (!input.environment.mantadDeployment) {
    return null
  }
  try {
    const readiness = await readActiveManagedMantadReadiness(input)
    return readiness?.pairing.available
      ? (parsePairingCode(readiness.pairing.url)?.publicKeyB64 ?? null)
      : null
  } catch {
    return null
  }
}
