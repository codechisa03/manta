// Journal instance-bound stop under the activation fence; refuse live/unknown terminal census and deactivate only after proven exit.
import { randomUUID } from 'node:crypto'
import type { MantadActivationRecord } from '../activation/mantad-activation-record'
import {
  readMantadActivationRecord,
  writeMantadActivationRecord
} from '../activation/mantad-activation-record-store'
import { sameMantadActivationRecord } from '../activation/mantad-activation-transaction'
import { writeMantadActivationTransaction } from '../activation/mantad-activation-transaction-store'
import { withMantadActivationLock } from '../activation/mantad-activation-lock'
import { mantadActivationFenceRefusal } from '../activation/mantad-activation-fence-hold'
import { runFencedStop } from '../activation/mantad-fenced-stop'
import {
  committedMantadDecommissionRecord,
  createMantadDecommissionTransaction,
  withMantadDecommissionProcessExited,
  withMantadDecommissionStopDispatched
} from '../lifecycle/mantad-decommission-transaction'
import {
  createMantadManagedStopRequest,
  readRemoteMantadManagedStopTarget
} from '../lifecycle/mantad-managed-remote-stop'
import { settleMantadDecommissionStop } from '../lifecycle/mantad-decommission-stop'
import type { MantadSlotOptions } from '../activation/mantad-recovery-slot'
import type { MantadDecommissionResult } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-decommission'
import {
  describeMantadLiveWork,
  MANTAD_UPDATE_ADMISSION_FENCE_MS,
  type MantadTerminalCensus
} from '../../../shared/remote-runtime/mantad-lifecycle/mantad-terminal-census'
import type { MantadTerminalCensusRequestOptions } from '../lifecycle/mantad-terminal-census-client'

type MantadDecommissionOptions = MantadSlotOptions & {
  /** Refuse if the host record changed since caller review. */
  record: MantadActivationRecord
  /** Fresh census must prove no live or uncounted terminals. */
  census: MantadTerminalCensus
  fencedCensus?: (options: MantadTerminalCensusRequestOptions) => Promise<MantadTerminalCensus>
  now?: () => Date
}

type Refusal = Extract<MantadDecommissionResult, { outcome: 'refused' }>

function refuse(verdict: Refusal['verdict'], code: string, reason: string): Refusal {
  return { outcome: 'refused', verdict, code, reason }
}

function censusRefusal(census: MantadTerminalCensus): Refusal | null {
  if (census.liveSessions === null) {
    return refuse(
      'unverifiable',
      'mantad_decommission_census_unavailable',
      'The terminal daemon did not answer a session count, so decommissioning could end ' +
        'running work. Retry when the host answers.'
    )
  }
  if (census.liveSessions > 0) {
    return refuse(
      'live',
      'mantad_decommission_terminals_running',
      `This host still has ${describeMantadLiveWork(census.liveSessions, census.liveRelays)}. ` +
        'Close them before decommissioning the server.'
    )
  }
  return null
}

export async function decommissionRemoteMantad(
  options: MantadDecommissionOptions
): Promise<MantadDecommissionResult> {
  const now = options.now ?? ((): Date => new Date())
  return withMantadActivationLock(
    options,
    async (lock) => {
      const record = await readMantadActivationRecord(options)
      if (!sameMantadActivationRecord(record, options.record)) {
        return refuse(
          'unverifiable',
          'mantad_decommission_record_changed',
          'The host activation record changed since it was reviewed. Refresh and try again.'
        )
      }
      const activeVersion = record.active
      if (!activeVersion) {
        return refuse(
          'unverifiable',
          'mantad_decommission_nothing_active',
          'No mantad version is active on this host, so there is nothing to decommission.'
        )
      }
      const census = censusRefusal(options.census)
      if (census) {
        return census
      }
      const target = await readRemoteMantadManagedStopTarget(options, activeVersion)
      if (target.state === 'refused') {
        return refuse(target.verdict, target.code, target.reason)
      }

      let transaction = createMantadDecommissionTransaction({
        transactionId: randomUUID(),
        recordBefore: { ...record, active: activeVersion },
        now: now()
      })
      const prepared = transaction
      const prepare = () => writeMantadActivationTransaction(options, prepared)
      const stale = (): Refusal =>
        refuse(
          'unverifiable',
          'mantad_decommission_census_stale',
          'The terminal count may have gone stale before stopping the server. Retry when ready.'
        )
      const dispatch = async (admissionDeadline?: number, stillFenced?: () => boolean) => {
        lock.retainOnError()
        const stopRequest = createMantadManagedStopRequest(
          target.context,
          transaction.transactionId,
          admissionDeadline
        )
        // Persist the exact request before the command may deliver it.
        transaction = withMantadDecommissionStopDispatched(prepared, stopRequest, now())
        await writeMantadActivationTransaction(options, transaction)
        if (stillFenced && !stillFenced()) {
          await prepare()
          return { state: 'stale' as const }
        }
        return settleMantadDecommissionStop(options, stopRequest, stillFenced)
      }
      let settlement: Awaited<ReturnType<typeof dispatch>>
      const count = options.fencedCensus
      if (target.fencedManagedStop && count) {
        const fenced = await runFencedStop({
          admissionFenceId: transaction.transactionId,
          recountCensus: (admissionFenceId) =>
            count({ admissionFenceId, closeAdmissionForMs: MANTAD_UPDATE_ADMISSION_FENCE_MS }),
          releaseIncumbentAdmission: async (admissionFenceId) => {
            await count({ admissionFenceId, closeAdmissionForMs: 0 })
          },
          now: () => now().getTime(),
          refuse: (recount) => censusRefusal(recount) ?? fencedCensusRefusal(recount),
          prepare,
          stale,
          stop: (stillFenced, deadline) => dispatch(deadline, stillFenced),
          stopMayHaveBeenSent: (result) => result.state === 'unsettled' || result.state === 'exited'
        })
        if ('refused' in fenced) {
          return fenced.refused
        }
        settlement = fenced.stopped
      } else {
        await prepare()
        settlement = await dispatch()
      }
      if (settlement.state === 'stale') {
        return stale()
      }
      if (settlement.state === 'withdrawn') {
        return refuse(settlement.verdict, 'mantad_decommission_stop_withdrawn', settlement.reason)
      }
      if (settlement.state === 'unsettled') {
        lock.retain()
        return refuse(settlement.verdict, 'mantad_decommission_stop_unsettled', settlement.reason)
      }
      transaction = withMantadDecommissionProcessExited(transaction, now())
      await writeMantadActivationTransaction(options, transaction)
      await writeMantadActivationRecord(options, committedMantadDecommissionRecord(transaction))
      return {
        outcome: 'decommissioned',
        version: activeVersion,
        retirement: settlement.retirement
      }
    },
    async () => {
      const refusal = await mantadActivationFenceRefusal(options, 'stop')
      return refuse('unverifiable', refusal.code, refusal.reason)
    }
  )
}

function fencedCensusRefusal(census: MantadTerminalCensus): Refusal | null {
  if (!census.admissionClosedUntil || census.chatSessions == null) {
    return refuse(
      'unverifiable',
      'mantad_decommission_census_unavailable',
      'The server could not fence new launches and count live work. Retry when the host answers.'
    )
  }
  if (census.chatSessions > 0) {
    return refuse(
      'live',
      'mantad_decommission_chats_running',
      'Chats are still running on this host. Close them before decommissioning the server.'
    )
  }
  return null
}
