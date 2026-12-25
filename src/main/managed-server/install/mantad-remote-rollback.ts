// Rollback restores a pre-activation snapshot: older builds may not understand newer state.
// Stop, rescue, restore, then launch; the rescue and fenced journal allow recovery of interrupted steps.
import { logMantadActivationOutcome } from '../activation/mantad-activation-outcome-log'
import type { MantadHostTransport } from './mantad-host-transport'
import type { MantadActivationRecord } from '../activation/mantad-activation-record'
import type { MantadTerminalCensus } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-terminal-census'
import type { MantadActivationVerdict } from '../activation/mantad-activation-gate'
import type { MantadDaemonProtocolFacts } from '../activation/mantad-daemon-protocol-crossing'
import { readMantadActivationRecord } from '../activation/mantad-activation-record-store'
import { sameMantadActivationRecord } from '../activation/mantad-activation-transaction'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  resolveMantadActivationReadinessTimeout,
  withMantadActivationLock
} from '../activation/mantad-activation-lock'
import { mantadActivationFenceRefusal } from '../activation/mantad-activation-fence-hold'
import { MANTAD_STARTUP_READINESS_TIMEOUT_MS } from '../../../shared/remote-runtime/mantad-distribution/mantad-profile-preflight'
import { rollbackMantadLocked } from '../lifecycle/mantad-rollback-transition'

export type MantadRollbackOptions = {
  conn: MantadHostTransport
  host: RemoteHostPlatform
  remoteHome: string
  record: MantadActivationRecord
  nodePath: string
  userDataDir: string
  bindHost: string
  port: number
  census: MantadTerminalCensus
  /** Close terminal admission, then recount under the host lock; any failure is unverifiable. */
  recountCensus: (admissionFenceId?: string) => Promise<MantadTerminalCensus>
  /** Reopen admission if rollback leaves the incumbent serving. */
  releaseIncumbentAdmission: (admissionFenceId?: string) => Promise<void>
  /** Expected hash from the client's copy of the rollback target. */
  targetBuildHash: string
  /** Protocol facts from the same target bytes. */
  targetDaemonProtocol: MantadDaemonProtocolFacts
  readinessTimeoutMs?: number
  now?: () => Date
  sleep?: (ms: number) => Promise<void>
  signal?: AbortSignal
}

export type MantadRollbackResult =
  | { outcome: 'rolled-back'; target: string; discarded: string[]; verdict: MantadActivationVerdict }
  | { outcome: 'refused'; code: string; reason: string }
  | { outcome: 'failed'; code: string; reason: string }

export async function rollbackMantad(input: MantadRollbackOptions): Promise<MantadRollbackResult> {
  const options = {
    ...input,
    readinessTimeoutMs: resolveMantadActivationReadinessTimeout(
      input.readinessTimeoutMs,
      MANTAD_STARTUP_READINESS_TIMEOUT_MS
    )
  }
  return logMantadActivationOutcome(
    `rollback to ${options.record.previous ?? 'none'}`,
    () =>
      withMantadActivationLock(
        options,
        async (lock) => {
          if (
            !sameMantadActivationRecord(await readMantadActivationRecord(options), options.record)
          ) {
            return {
              outcome: 'refused',
              code: 'mantad_rollback_record_changed',
              reason:
                'The host activation record changed while this rollback was waiting. Refresh the ' +
                'host state and review the new rollback target before trying again.'
            }
          }
          return rollbackMantadLocked(options, lock)
        },
        async () => {
          const { code, reason } = await mantadActivationFenceRefusal(options, 'rollback')
          return { outcome: 'refused', code, reason }
        }
      ),
    ['rolled-back']
  )
}
