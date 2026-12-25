// SSH channel closure does not prove host mutation exit; only command output or exit may release the activation fence.
import { MANTAD_STATE_MUTATION_DEADLINE_SECONDS } from './mantad-state-snapshot'
import {
  MANTAD_STATE_MUTATION_BUSY,
  MANTAD_STATE_MUTATION_DEADLINE
} from './mantad-state-snapshot-members'
import type { MantadRemoteExecTarget } from '../install/mantad-remote-runtime-control'
import {
  execCommand,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import { isMantadFenceLost, MantadFenceLostError } from '../activation/mantad-activation-fence-scope'

// Let the host deadline kill workload before client observation times out.
export const MANTAD_STATE_MUTATION_CLIENT_TIMEOUT_MS =
  (MANTAD_STATE_MUTATION_DEADLINE_SECONDS + 60) * 1000

function unconfirmed(error: Error): Error & { sshChannelCloseConfirmed: false } {
  return Object.assign(error, { sshChannelCloseConfirmed: false as const })
}

/** Do not abort observation: caller cancellation cannot stop host-side mutation. */
export async function execMantadStateMutation(
  target: MantadRemoteExecTarget,
  command: string
): Promise<string> {
  let output: string
  try {
    output = await execCommand(target.conn, command, {
      wrapCommand: target.host.commandDialect !== 'powershell',
      timeoutMs: MANTAD_STATE_MUTATION_CLIENT_TIMEOUT_MS
    })
  } catch (error) {
    // Channel termination flags uncertainty; exit-status errors prove completion.
    if (error instanceof Error && 'sshChannelCloseConfirmed' in error) {
      throw unconfirmed(error)
    }
    throw isMantadFenceLost(error) ? new MantadFenceLostError() : error
  }
  const verdict = output.trim().split('\n').pop()?.trim()
  if (verdict === MANTAD_STATE_MUTATION_BUSY) {
    throw unconfirmed(
      new Error('Another snapshot capture or restore is still running on the host.')
    )
  }
  if (verdict === MANTAD_STATE_MUTATION_DEADLINE) {
    throw unconfirmed(
      new Error(
        `A snapshot capture or restore ran past ${MANTAD_STATE_MUTATION_DEADLINE_SECONDS}s and ` +
          'the host stopped it part way through.'
      )
    )
  }
  return output
}

/** Fall back only for finished failures; unconfirmed mutation remains fenced. */
export function execMantadStateMutationOr(
  target: MantadRemoteExecTarget,
  command: string,
  fallback = ''
): Promise<string> {
  return execMantadStateMutation(target, command).catch((error: unknown) => {
    // Lost ownership is a refusal, never a capture failure eligible for fallback.
    if (isUnconfirmedSshCommandTermination(error) || error instanceof MantadFenceLostError) {
      throw error
    }
    return fallback
  })
}
