import { randomUUID } from 'node:crypto'
import { MANTAD_NODE_RUNTIME_IDENTITY } from '../../../shared/remote-runtime/mantad-distribution/mantad-node-runtime-identity'
import { MANTAD_NODE_RUNTIME_MARKER_FILENAME } from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import { MANTAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/mantad-distribution/mantad-standalone-executable'
import {
  MANTAD_PROFILE_PREFLIGHT_FLAG,
  MANTAD_PROFILE_PREFLIGHT_TIMEOUT_MS,
  MANTAD_RECORD_STARTUP_QUALIFICATION_ENV,
  parseMantadProfilePreflight,
  type MantadPreflightRuntimeIdentity,
  type MantadProfilePreflightResponse
} from '../../../shared/remote-runtime/mantad-distribution/mantad-profile-preflight'
import { assertPosixMantadHost } from './mantad-remote-host-support'
import {
  mantadWindowsNodeCommandLine,
  mantadWindowsSlotOpCommand,
  readMantadWindowsEncodedAnswer
} from './mantad-remote-windows-node'
import { readWindowsMantadSlotEntry } from './mantad-remote-launch-windows'
import { MANTAD_WINDOWS_RUNTIME_MARKER } from '../host-state/mantad-windows-host-script'
import { mantadNodeSlotRuntimeCommand, selectMantadSlotEntryCommand } from './mantad-remote-runtime'
import { execCommand, isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { SYSTEM_SSH_TRANSPORT_EXIT_CODE } from '../../ssh/system-transport/system-ssh-operation-lifecycle'
import { errorMessage } from '../../../shared/errors/error-message'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import type { MantadHostTransport } from './mantad-host-transport'

/** The preflight timed out or lost its channel before the host answered, so it proves nothing about the host. */
export class MantadPreflightUnansweredError extends Error {
  constructor(cause: unknown) {
    super(errorMessage(cause), { cause })
    this.name = 'MantadPreflightUnansweredError'
  }
}

export function mantadProfilePreflightCommand(
  host: RemoteHostPlatform,
  directory: string,
  nonce: string,
  probeDaemonsUnder?: string,
  recordStartupQualification = false
): string {
  assertPosixMantadHost(host)
  const standalone = quotePosixShell(
    joinRemotePath(host, directory, MANTAD_STANDALONE_POSIX_EXECUTABLE)
  )
  // New candidates use either a standalone binary or pinned Node; host Node fallback could mask an incomplete slot.
  const marker = quotePosixShell(
    joinRemotePath(host, directory, MANTAD_NODE_RUNTIME_MARKER_FILENAME)
  )
  const launch = [
    'MANTA_BACKGROUND_LAUNCH=1',
    ...(recordStartupQualification ? [`${MANTAD_RECORD_STARTUP_QUALIFICATION_ENV}=1`] : []),
    '"$mantad_runtime"',
    '${mantad_entry:+"$mantad_entry"}',
    MANTAD_PROFILE_PREFLIGHT_FLAG,
    quotePosixShell(nonce),
    ...(probeDaemonsUnder === undefined ? [] : [quotePosixShell(probeDaemonsUnder)])
  ].join(' ')
  return (
    `if [ -x ${standalone} ]; then mantad_runtime=${standalone}; mantad_entry=; ` +
    `elif [ -e ${marker} ]; then ${mantadNodeSlotRuntimeCommand(host, directory)}${selectMantadSlotEntryCommand(host, directory)}; ` +
    `else exit 78; fi; unset BUN_BE_BUN BUN_OPTIONS; ${launch}`
  )
}

/** Qualify the candidate; given the served data root, it also names the daemon generations alive there. */
export async function preflightInstalledMantad(options: {
  conn: MantadHostTransport
  host: RemoteHostPlatform
  remoteInstallDir: string
  probeDaemonsUnder?: string
  /** POSIX only: the candidate records its startup qualification once its full check passes. */
  recordStartupQualification?: boolean
  fullVersion: string
  /** Override for cross-version updates whose bundled Node differs from the running build's pin. */
  expectedRuntimeIdentity?: MantadPreflightRuntimeIdentity
  signal?: AbortSignal
}): Promise<MantadProfilePreflightResponse> {
  const nonce = randomUUID()
  const command = isWindowsRemoteHost(options.host)
    ? await windowsMantadProfilePreflightCommand(options, nonce)
    : mantadProfilePreflightCommand(
        options.host,
        options.remoteInstallDir,
        nonce,
        options.probeDaemonsUnder,
        options.recordStartupQualification
      )
  const output = await execPreflightCommand(options.conn, command, {
    signal: options.signal,
    timeoutMs: MANTAD_PROFILE_PREFLIGHT_TIMEOUT_MS,
    wrapCommand: !isWindowsRemoteHost(options.host)
  })
  return parseMantadProfilePreflight(
    output,
    nonce,
    options.expectedRuntimeIdentity ?? [
      MANTAD_NODE_RUNTIME_IDENTITY,
      { runtime: 'bun', runtimeVersion: '*' }
    ],
    options.fullVersion
  )
}

async function execPreflightCommand(
  conn: MantadHostTransport,
  command: string,
  options: NonNullable<Parameters<typeof execCommand>[2]>
): Promise<string> {
  const systemSsh = conn.usesSystemSshTransport?.() === true
  try {
    return await execCommand(conn, command, options)
  } catch (error) {
    // Only the remote command's own exit is the host's answer; OpenSSH exits 255 for itself.
    const hostExited =
      isSshCommandExitError(error) &&
      !(systemSsh && error.exitCode === SYSTEM_SSH_TRANSPORT_EXIT_CODE)
    if (hostExited || options.signal?.aborted) {
      throw error
    }
    throw new MantadPreflightUnansweredError(error)
  }
}

// Windows uses plain argv; mantad opens no window and needs no background-launch environment.
async function windowsMantadProfilePreflightCommand(
  options: {
    conn: MantadHostTransport
    host: RemoteHostPlatform
    remoteInstallDir: string
    probeDaemonsUnder?: string
    signal?: AbortSignal
  },
  nonce: string
): Promise<string> {
  const { host, remoteInstallDir } = options
  const slotAnswer = await execPreflightCommand(
    options.conn,
    mantadWindowsSlotOpCommand(host, remoteInstallDir, 'slot-runtime', [remoteInstallDir]),
    { signal: options.signal, wrapCommand: false }
  )
  const runtime = readMantadWindowsEncodedAnswer(slotAnswer, MANTAD_WINDOWS_RUNTIME_MARKER)
  if (!runtime) {
    throw new Error('The Windows host did not name the runtime this mantad slot needs.')
  }
  const slotEntry = readWindowsMantadSlotEntry(slotAnswer, host, remoteInstallDir)
  return mantadWindowsNodeCommandLine(runtime, [
    ...(slotEntry ? [slotEntry] : []),
    MANTAD_PROFILE_PREFLIGHT_FLAG,
    nonce,
    ...(options.probeDaemonsUnder === undefined ? [] : [options.probeDaemonsUnder])
  ])
}
