// Win32-OpenSSH kills session jobs; require native breakaway without WMI/PowerShell, then record PID plus creation time.
import {
  MANTAD_WINDOWS_BREAKAWAY_CONTRACT,
  parseWindowsBreakawayLaunchReport,
  WINDOWS_BREAKAWAY_ENV_FLAG,
  WINDOWS_BREAKAWAY_LAUNCH_FLAG,
  WINDOWS_BREAKAWAY_PROCESS_FILE_FLAG,
  WINDOWS_BREAKAWAY_STDERR_FLAG,
  WINDOWS_BREAKAWAY_STDERR_KEEP_PREVIOUS_FLAG,
  WINDOWS_BREAKAWAY_STDOUT_FLAG
} from '../../../shared/remote-runtime/mantad-lifecycle/windows-breakaway-launch'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  mantadWindowsNodeCommandLine,
  mantadWindowsSlotOpCommand,
  readMantadWindowsEncodedAnswer
} from './mantad-remote-windows-node'
import {
  MANTAD_WINDOWS_ENTRY_MARKER,
  MANTAD_WINDOWS_RUNTIME_MARKER
} from '../host-state/mantad-windows-host-script'
import {
  MANTAD_LOG_FILENAME,
  MANTAD_READINESS_FILENAME,
  MANTAD_WINDOWS_PROCESS_FILENAME
} from './mantad-remote-host-support'
import { mantadManagedLaunchEnv, type MantadLaunchSpec } from './mantad-remote-launch'
import { MANTAD_WINDOWS_LAUNCH_REFUSED_CODE } from '../../mantad/diagnostics/mantad-host-unavailable'

export class MantadWindowsLaunchRefusedError extends Error {
  readonly code = MANTAD_WINDOWS_LAUNCH_REFUSED_CODE
  constructor(reason: string) {
    super(
      `The Windows host refused to start mantad outside the SSH session (${reason}). mantad needs ` +
        'a job that allows breakaway and a slot with the process-tree launcher; it never falls ' +
        'back to WMI.'
    )
    this.name = 'MantadWindowsLaunchRefusedError'
  }
}

/** The launcher reported that it could not start mantad. */
export class MantadWindowsLaunchFailedError extends Error {
  constructor(detail: string) {
    super(`mantad's Windows launcher did not start the candidate: ${detail}.`)
    this.name = 'MantadWindowsLaunchFailedError'
  }
}

/** Resolve pinned slot runtime and remove stale instance-stop intent before launch. */
export function windowsMantadLaunchRuntimeCommand(
  host: RemoteHostPlatform,
  slotDir: string
): string {
  return mantadWindowsSlotOpCommand(host, slotDir, 'slot-runtime', [slotDir, 'clear-stop-request'])
}

export function readWindowsMantadSlotRuntime(output: string): string {
  const runtime = readMantadWindowsEncodedAnswer(output, MANTAD_WINDOWS_RUNTIME_MARKER)
  if (!runtime) {
    throw new Error('The Windows host did not name the runtime this mantad slot needs.')
  }
  return runtime
}

/** Older host scripts omit entry, implying the legacy single-file launcher. */
export function readWindowsMantadSlotEntry(
  output: string,
  host: RemoteHostPlatform,
  slotDir: string
): string {
  return (
    readMantadWindowsEncodedAnswer(output, MANTAD_WINDOWS_ENTRY_MARKER) ??
    joinRemotePath(host, slotDir, 'mantad.js')
  )
}

export function windowsMantadLaunchCommand(
  host: RemoteHostPlatform,
  spec: MantadLaunchSpec,
  slotRuntime: string,
  slotEntry = joinRemotePath(host, spec.remoteInstallDir, 'mantad.js')
): string {
  const dir = spec.remoteInstallDir
  return mantadWindowsNodeCommandLine(slotRuntime, [
    ...(slotEntry ? [slotEntry] : []),
    WINDOWS_BREAKAWAY_LAUNCH_FLAG,
    // CREATE_ALWAYS removes stale readiness before the launcher returns.
    WINDOWS_BREAKAWAY_STDOUT_FLAG,
    joinRemotePath(host, dir, MANTAD_READINESS_FILENAME),
    WINDOWS_BREAKAWAY_STDERR_FLAG,
    joinRemotePath(host, dir, MANTAD_LOG_FILENAME),
    // Preserve previous stderr for crash diagnosis across restart.
    WINDOWS_BREAKAWAY_STDERR_KEEP_PREVIOUS_FLAG,
    WINDOWS_BREAKAWAY_PROCESS_FILE_FLAG,
    joinRemotePath(host, dir, MANTAD_WINDOWS_PROCESS_FILENAME),
    WINDOWS_BREAKAWAY_ENV_FLAG,
    `MANTA_VERSION=${spec.fullVersion}`,
    WINDOWS_BREAKAWAY_ENV_FLAG,
    `MANTA_USER_DATA=${spec.userDataDir}`,
    ...mantadManagedLaunchEnv(spec).flatMap(([name, value]) => [
      WINDOWS_BREAKAWAY_ENV_FLAG,
      `${name}=${value}`
    ]),
    MANTAD_WINDOWS_BREAKAWAY_CONTRACT.argsFlag,
    '--json',
    '--bind',
    spec.bindHost,
    '--port',
    String(spec.port)
  ])
}

export function hasWindowsMantadLaunchReport(output: string): boolean {
  return parseWindowsBreakawayLaunchReport(MANTAD_WINDOWS_BREAKAWAY_CONTRACT, output) !== null
}

/** Return launched PID or surface native-breakaway refusal/failure. */
export function readWindowsMantadLaunchReport(output: string): number {
  const report = parseWindowsBreakawayLaunchReport(MANTAD_WINDOWS_BREAKAWAY_CONTRACT, output)
  if (report?.method === 'breakaway') {
    return report.pid
  }
  if (report?.method === 'unavailable') {
    throw new MantadWindowsLaunchRefusedError(
      report.step ? `${report.reason} at ${report.step}` : report.reason
    )
  }
  if (report?.method === 'failed') {
    throw new MantadWindowsLaunchFailedError(
      `${report.reason}${report.step ? ` at ${report.step}` : ''} (code ${String(report.code ?? 0)})`
    )
  }
  throw new Error("mantad's Windows launcher did not start the candidate: no launch report.")
}
