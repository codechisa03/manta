// Decorate logged errors with a bounded redacted host tail, never telemetry; missing host evidence preserves the original failure.
import { redactString } from '../../../shared/observability/redactor'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { MANTAD_LOG_FILENAME } from './mantad-remote-host-support'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import {
  mantadWindowsSlotOpCommand,
  readMantadWindowsEncodedAnswer
} from './mantad-remote-windows-node'
import { MANTAD_WINDOWS_LOG_TAIL_MARKER } from '../host-state/mantad-windows-host-script'
import type { MantadRemoteExecTarget } from './mantad-remote-runtime-control'

export const MANTAD_LOG_TAIL_LINES = 40
export const MANTAD_LOG_TAIL_MAX_BYTES = 8 * 1024
// Error decoration must not add an unbounded delay.
const MANTAD_LOG_TAIL_TIMEOUT_MS = 10_000

export function mantadLogTailCommand(host: RemoteHostPlatform, slotDir: string): string {
  const log = joinRemotePath(host, slotDir, MANTAD_LOG_FILENAME)
  if (isWindowsRemoteHost(host)) {
    return mantadWindowsSlotOpCommand(host, slotDir, 'log-tail', [
      log,
      String(MANTAD_LOG_TAIL_MAX_BYTES)
    ])
  }
  return `tail -c ${MANTAD_LOG_TAIL_MAX_BYTES} ${quotePosixShell(log)} 2>/dev/null || true`
}

export function parseMantadLogTail(host: RemoteHostPlatform, output: string): string | null {
  const raw = isWindowsRemoteHost(host)
    ? (readMantadWindowsEncodedAnswer(output, MANTAD_WINDOWS_LOG_TAIL_MARKER) ?? '')
    : output
  const bounded = Buffer.from(raw, 'utf8').subarray(-MANTAD_LOG_TAIL_MAX_BYTES).toString('utf8')
  const lines = bounded.replace(/\s+$/u, '').split(/\r?\n/u).slice(-MANTAD_LOG_TAIL_LINES)
  const tail = redactString(lines.join('\n'))
  return tail.trim() ? tail : null
}

async function readMantadLogTail(
  target: MantadRemoteExecTarget,
  slotDir: string
): Promise<string | null> {
  try {
    // Observe cancellation failures without reusing the already-aborted request signal.
    const output = await execCommand(target.conn, mantadLogTailCommand(target.host, slotDir), {
      wrapCommand: target.host.commandDialect !== 'powershell',
      timeoutMs: MANTAD_LOG_TAIL_TIMEOUT_MS
    })
    return parseMantadLogTail(target.host, output)
  } catch (error) {
    console.warn('[ssh] Could not read the mantad.log tail:', error)
    return null
  }
}

export async function withMantadLogTail(
  target: MantadRemoteExecTarget,
  slotDir: string,
  message: string
): Promise<string> {
  const tail = await readMantadLogTail(target, slotDir)
  return tail ? `${message}\nLast lines of mantad.log:\n${tail}` : message
}
