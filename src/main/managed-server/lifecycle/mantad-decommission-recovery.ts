import { writeMantadActivationRecord } from '../activation/mantad-activation-record-store'
import type { MantadActivationRecoveryResult } from '../activation/mantad-activation-recovery'
import type { MantadDecommissionRecoveryPlan } from './mantad-decommission-transaction'
import { recoverFencedMantadStop, settleMantadDecommissionStop } from './mantad-decommission-stop'
import {
  mantadLivenessProbeCommand,
  mantadLivenessProvenExited,
  parseMantadLiveness
} from '../install/mantad-remote-launch'
import { execMantadRemote } from '../install/mantad-remote-runtime-control'
import {
  ensureMantadSlotServing,
  mantadSlotDir,
  resolveMantadSlotIdentity,
  type MantadSlotOptions
} from '../activation/mantad-recovery-slot'

/** Only proven exit clears an interrupted decommission journal. */
export async function reconcileMantadDecommission(
  options: MantadSlotOptions,
  plan: MantadDecommissionRecoveryPlan
): Promise<MantadActivationRecoveryResult> {
  if (plan.action === 'keep-serving') {
    const identity = await resolveMantadSlotIdentity(options, plan.version)
    return {
      outcome: 'recovered',
      resolution: 'restored-incumbent',
      activeVersion: plan.version,
      readiness: await ensureMantadSlotServing(options, identity)
    }
  }
  if (plan.action === 'resume-stop') {
    const settlement = await (plan.request.schemaVersion === 2
      ? recoverFencedMantadStop(options, plan.request)
      : settleMantadDecommissionStop(options, plan.request))
    if (settlement.state === 'unsettled') {
      return {
        outcome: 'refused',
        verdict: settlement.verdict,
        code: 'mantad_recovery_decommission_unsettled',
        reason: settlement.reason
      }
    }
    if (settlement.state === 'withdrawn') {
      return reconcileMantadDecommission(options, {
        action: 'keep-serving',
        version: plan.request.version
      })
    }
    return reconcileMantadDecommission(options, {
      action: 'confirm-decommissioned',
      version: plan.request.version,
      record: plan.record
    })
  }
  // Live or unanswered slots retain the fence; only proven exit permits commit.
  const liveness = parseMantadLiveness(
    await execMantadRemote(
      options,
      mantadLivenessProbeCommand(options.host, mantadSlotDir(options, plan.version))
    )
  )
  if (!mantadLivenessProvenExited(liveness)) {
    return {
      outcome: 'refused',
      verdict: liveness === 'LIVE' ? 'live' : 'unverifiable',
      code: 'mantad_recovery_decommissioned_slot_not_exited',
      reason: `mantad ${plan.version} is recorded as stopped but is ${liveness.toLowerCase()}.`
    }
  }
  if (plan.record) {
    await writeMantadActivationRecord(options, plan.record)
  }
  return { outcome: 'recovered', resolution: 'committed', activeVersion: null, readiness: null }
}
