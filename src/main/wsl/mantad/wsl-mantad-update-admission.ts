/** Reuse SSH update admission: keep newer, rolled-back or launch-rejected incumbents serving; fenced activation replans before committing. */
import {
  MANTAD_HOST_NEWER_DEFERRAL_CODE,
  MANTAD_UPDATE_WSL_MOVE_RUNNING_CODE,
  type WslHostDeferredUpdate,
  type WslHostPastLiveTerminals
} from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { refuseMantadHostDowngrade } from '../../managed-server/activation/mantad-host-version-admission'
import type { ServeReadiness } from '../../server/serve-readiness'
import type { MantadActivationRecord } from '../../managed-server/activation/mantad-activation-record'
import { readMantadActivationRecord } from '../../managed-server/activation/mantad-activation-record-store'
import { readMantadActivationTransaction } from '../../managed-server/activation/mantad-activation-transaction-store'
import { isWaitingMantadUpdateDeferral } from '../../managed-server/lifecycle/mantad-managed-auto-update'
import {
  managedMantadUpdateForce,
  mantadUpdateSkipRefusal,
  planMantadUpdateForIntent,
  type ManagedMantadAutoUpdatePlan,
  type MantadUpdateIntent
} from '../../managed-server/lifecycle/mantad-managed-update-decision'
import {
  mantadUpdateFailureThisLaunch,
  recordMantadUpdateFailedThisLaunch,
  type MantadUpdateFailure,
  type MantadUpdateFailureHost
} from '../../managed-server/lifecycle/mantad-managed-update-failure-memory'
import { MANTAD_ACTIVATION_POLICY_REFUSED_CODE } from '../../managed-server/activation/mantad-installed-activation'
import {
  mantadSlotDir,
  slotProvenStopped,
  type MantadSlotOptions
} from '../../managed-server/activation/mantad-recovery-slot'
import { adoptRunningMantadVersion } from '../../managed-server/activation/mantad-running-version-adoption'
import type { WslMantadLaunch } from './wsl-mantad-launch-contract'
import type { MantadUpdateForce } from '../../managed-server/activation/mantad-update-plan'
import {
  isForceableMantadDeferral,
  managedMantadDeployPolicy
} from '../../managed-server/lifecycle/mantad-managed-runtime-context'
import {
  mantadUpdateChatBlockers,
  type MantadTerminalCensus
} from '../../../shared/remote-runtime/mantad-lifecycle/mantad-terminal-census'

type WslMantadReadyLaunch = Extract<WslMantadLaunch, { outcome: 'ready' }>

export type WslMantadUpdateAdmission =
  | {
      action: 'serve'
      version: string
      readiness: ServeReadiness
      deferredUpdate: WslHostDeferredUpdate | null
    }
  /** Another run holds the host fence; a later connect adopts or deploys. */
  | { action: 'defer'; deferredUpdate: WslHostDeferredUpdate }
  /** Deploy this app's build on this record. */
  | { action: 'deploy'; record: MantadActivationRecord }

export async function admitWslMantadUpdate(args: {
  slot: MantadSlotOptions
  record: MantadActivationRecord
  candidateVersion: string
  appVersion: string
  host: MantadUpdateFailureHost
  intent: MantadUpdateIntent
  /** A project move to this distro runs here: a redeploy would cut it off, even when forced. */
  moveRunning?: boolean
}): Promise<WslMantadUpdateAdmission> {
  const { record, candidateVersion, appVersion } = args
  const incumbent = record.active
  if (!incumbent) {
    return { action: 'deploy', record }
  }
  const failure = mantadUpdateFailureThisLaunch(args.host)
  const plan = planMantadUpdateForIntent(args.intent, {
    record,
    candidateVersion,
    appVersion,
    failedBefore: failure !== null
  })
  const heldForMove = args.moveRunning === true && plan.action === 'update'
  if (!heldForMove && (plan.action !== 'skip' || plan.reason === 'current')) {
    return { action: 'deploy', record }
  }
  const adopted = await adoptRunningMantadVersion(args.slot, record, candidateVersion).catch(
    async (error: unknown) => {
      // An incumbent proven dead and unable to start has nothing to keep serving; deploy re-plans (#52171).
      const dir = (version: string): string => mantadSlotDir(args.slot, version)
      const stopped = await slotProvenStopped(args.slot, dir(incumbent), [
        dir(candidateVersion)
      ]).catch(() => false)
      if (!stopped) {
        throw error
      }
      return null
    }
  )
  if (!adopted) {
    // Nothing active any more: deploy on the record the wake read; its fenced admission re-plans.
    return { action: 'deploy', record: await readMantadActivationRecord(args.slot) }
  }
  if ('outcome' in adopted) {
    const { candidateVersion: version, code, reason, forceable } = adopted
    return {
      action: 'defer',
      deferredUpdate: { candidateVersion: version, code, reason, forceable: forceable === true }
    }
  }
  return {
    action: 'serve',
    version: adopted.version,
    readiness: adopted.readiness,
    deferredUpdate:
      adopted.version === candidateVersion
        ? null
        : heldForMove
          ? {
              candidateVersion,
              code: MANTAD_UPDATE_WSL_MOVE_RUNNING_CODE,
              reason:
                'A project is moving to this WSL host; its server updates once the move finishes.',
              forceable: false
            }
          : skippedUpdateHint(plan, failure, record, candidateVersion, appVersion)
  }
}

/** The launch an admission ends in, or the record to deploy on. */
export async function admitWslMantadLaunch(
  args: Parameters<typeof admitWslMantadUpdate>[0],
  distro: string,
  readyLaunch: (serving: {
    fullVersion: string
    readiness: ServeReadiness
  }) => Promise<WslMantadReadyLaunch>
): Promise<WslMantadLaunch | MantadActivationRecord> {
  const admission = await admitWslMantadUpdate(args)
  if (admission.action === 'deploy') {
    return admission.record
  }
  if (admission.action === 'defer') {
    return { outcome: 'deferred', distro, ...admission.deferredUpdate }
  }
  const ready = await readyLaunch({
    fullVersion: admission.version,
    readiness: admission.readiness
  })
  return admission.deferredUpdate ? { ...ready, deferredUpdate: admission.deferredUpdate } : ready
}

/** Offer Update/Force for retriable host deferrals; newer hosts get no hint because Update cannot change that refusal. */
function skippedUpdateHint(
  plan: ManagedMantadAutoUpdatePlan,
  failure: MantadUpdateFailure | null,
  record: MantadActivationRecord,
  candidateVersion: string,
  appVersion: string
): WslHostDeferredUpdate | null {
  if (plan.action !== 'skip') {
    return null
  }
  if (plan.reason === 'failed-before' && failure) {
    return { candidateVersion, ...failure, forceable: true }
  }
  const refusal =
    plan.reason === 'rolled-back'
      ? mantadUpdateSkipRefusal(plan, record, candidateVersion, appVersion)
      : null
  return refusal
    ? {
        candidateVersion,
        code: MANTAD_ACTIVATION_POLICY_REFUSED_CODE,
        reason: refusal,
        forceable: true
      }
    : null
}

/** Do not retry rejected/thrown incumbent updates this launch, matching SSH. Waits/policy refusals never attempted activation and record no failure. */
export function recordWslMantadUpdateFailure(
  host: MantadUpdateFailureHost,
  incumbentVersion: string | null,
  failure: MantadUpdateFailure | null
): void {
  if (incumbentVersion && failure) {
    recordMantadUpdateFailedThisLaunch(host, failure)
  }
}

export function wslMantadDeferralFailure(deployed: {
  code: string
  reason: string
}): MantadUpdateFailure | null {
  return isWaitingMantadUpdateDeferral(deployed.code) ||
    deployed.code === MANTAD_ACTIVATION_POLICY_REFUSED_CODE
    ? null
    : { code: deployed.code, reason: deployed.reason }
}

/** A policy refusal over a host a newer Manta runs gets its own code: an Update cannot pass it. */
export async function wslMantadDeferralCode(
  slot: MantadSlotOptions,
  deployed: { code: string; fullVersion: string },
  appVersion: string
): Promise<string> {
  if (deployed.code !== MANTAD_ACTIVATION_POLICY_REFUSED_CODE) {
    return deployed.code
  }
  const record = await readMantadActivationRecord(slot).catch(() => null)
  return record && refuseMantadHostDowngrade(record, deployed.fullVersion, appVersion)
    ? MANTAD_HOST_NEWER_DEFERRAL_CODE
    : deployed.code
}

/** The record only once the incumbent is back and no journal awaits recovery; else null. */
export async function readRestoredWslMantadRecord(
  slot: MantadSlotOptions,
  incumbent: string
): Promise<MantadActivationRecord | null> {
  // Unreadable transaction state proves no restoration; preserve the rejection.
  if (await readMantadActivationTransaction(slot).catch(() => true)) {
    return null
  }
  const record = await readMantadActivationRecord(slot).catch(() => null)
  return record?.active === incumbent ? record : null
}

/**
 * Passing live terminals stays an Update (its admission keeps refusing a newer Manta's host) and
 * passes only a counted census; only a confirmed Update anyway passes an uncounted one, and plain
 * Force defers that back to the confirm.
 */
export function wslMantadDeployForce(
  intent: MantadUpdateIntent,
  pastLiveTerminals: WslHostPastLiveTerminals | undefined
): MantadUpdateForce | undefined {
  if (pastLiveTerminals) {
    return managedMantadUpdateForce({ pastLiveTerminals })
  }
  return intent === 'force' ? 'live-terminals' : undefined
}

/** SSH's deploy policy for this intent, with the force passing live terminals implies. */
export function wslMantadDeployPolicy(
  ...[context, appVersion, intent, pastLiveTerminals]: Parameters<typeof managedMantadDeployPolicy>
): ReturnType<typeof managedMantadDeployPolicy> & { force: MantadUpdateForce | undefined } {
  return {
    ...managedMantadDeployPolicy(context, appVersion, intent, pastLiveTerminals),
    force: wslMantadDeployForce(intent, pastLiveTerminals)
  }
}

/** A deferred deploy as the host row shows it, with whether its census counted no chats. */
export async function wslMantadDeferredUpdate(
  slot: MantadSlotOptions,
  deployed: {
    code: string
    reason: string
    fullVersion: string
    forceable?: true
    firstBlockingChatTitle?: string
  },
  appVersion: string,
  incumbent: { version: string | null; census: MantadTerminalCensus | undefined }
): Promise<WslHostDeferredUpdate> {
  return {
    candidateVersion: deployed.fullVersion,
    code: await wslMantadDeferralCode(slot, deployed, appVersion),
    reason: deployed.reason,
    incumbentVersion: incumbent.version,
    ...(deployed.firstBlockingChatTitle
      ? { firstBlockingChatTitle: deployed.firstBlockingChatTitle }
      : {}),
    forceable:
      isForceableMantadDeferral(deployed) || deployed.code === MANTAD_ACTIVATION_POLICY_REFUSED_CODE,
    // Only a counted zero lets passing live terminals proceed; older servers report no chat count.
    ...(incumbent.census && mantadUpdateChatBlockers(incumbent.census) === 0
      ? { countedNoChats: true as const }
      : {}),
    ...(incumbent.census?.incumbentStopped ? { incumbentStopped: true as const } : {})
  }
}
