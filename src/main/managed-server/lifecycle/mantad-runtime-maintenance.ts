import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { redactRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type {
  MantadManagedDeployResult,
  MantadManagedPastLiveTerminals
} from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import { track } from '../../telemetry/client'
import { observeManagedUpdatePromise } from '../../telemetry/remote-outcome-rollup'

import { materializeMantadArtifact } from '../../mantad/artifact-slots/mantad-artifact-materializer'
import { holdWslForSshUpgrade } from '../../wsl/execution/wsl-ssh-upgrade-hold'
import { wakeAlreadyActiveMantad } from './mantad-already-active-wake'
import {
  clearManagedMantadUpdateDeferral,
  recordManagedMantadUpdateDeferral
} from './mantad-managed-update-deferrals'

import {
  isForceableMantadDeferral,
  managedMantadSlot,
  probeManagedMantadReadiness,
  resolveLinkedMantadContext
} from './mantad-managed-runtime-context'

import type { requireManagedMantadEnvironment } from './mantad-managed-runtime-context'

import type { MantadRemoteContext } from '../install/mantad-remote-context'
import type { MantadDeployOptions } from '../install/mantad-remote-deploy'
import type { MantadUpdateForce } from '../activation/mantad-update-plan'
import { MANTAD_ACTIVATION_POLICY_REFUSED_CODE } from '../activation/mantad-installed-activation'
import {
  pruneManagedMantadVersions,
  pruneSupersededMantadCandidates
} from './mantad-managed-version-gc'

import { deployMantadForHost } from './mantad-bun-deploy'
import { clearMantadUpdateFailedThisLaunch } from './mantad-managed-update-failure-memory'
import {
  admitConfirmedIncumbent,
  admitMantadRecordForIntent,
  managedMantadUpdateForce
} from './mantad-managed-update-decision'
import { collectManagedTerminalCensus } from './mantad-terminal-census-client'
import { updateTerminalCounts } from '../activation/mantad-fenced-stop'
import { refreshMaintainedMantadPairing } from './mantad-maintenance-pairing-refresh'
import type { LifecycleArgs } from './mantad-managed-lifecycle'
import { withManagedMantadLifecycle, followLaunchedServerPort } from './mantad-managed-lifecycle'

export async function updateManagedMantadEnvironment(
  userDataPath: string,
  args: LifecycleArgs & {
    force?: boolean
    pastLiveTerminals?: MantadManagedPastLiveTerminals
    endInProcessTerminals?: boolean
  }
): Promise<MantadManagedDeployResult> {
  const { pastLiveTerminals } = args
  // Update anyway keeps Update's version admission even if a caller also passed force.
  const intent = args.force && !pastLiveTerminals ? 'force' : 'update'
  const run = withManagedMantadLifecycle(userDataPath, args.selector, async (managed) => {
    const admitIntent = admitMantadRecordForIntent(intent, getAppEnvironment().getVersion())
    // Checked under the host fence: another desktop may have activated a build since the confirm.
    const admitRecord: NonNullable<MantadDeployOptions['admitRecord']> = pastLiveTerminals
      ? admitConfirmedIncumbent(admitIntent, pastLiveTerminals.incumbentVersion)
      : admitIntent
    // A confirmed uncounted census needs full force, which still requires proof no daemon is running.
    const force = managedMantadUpdateForce(args)
    const result = await runManagedMantadUpdate(
      userDataPath,
      managed,
      await resolveLinkedMantadContext(managed.environment, managed.deployment, args.signal),
      {
        signal: args.signal,
        force,
        admitRecord,
        assessChatRestart: !args.endInProcessTerminals || !!pastLiveTerminals
      }
    )
    // A completed manual update clears automatic failure suppression; deferred attempts do not.
    if (result.outcome !== 'deferred') {
      clearMantadUpdateFailedThisLaunch({ kind: 'ssh', id: managed.deployment.sshTargetId })
    }
    return result
  })
  return observeManagedUpdatePromise(run, args.signal, (p) =>
    track('remote_server_update_result', p)
  )
}

export async function runManagedMantadUpdate(
  userDataPath: string,
  { environment, deployment }: Awaited<ReturnType<typeof requireManagedMantadEnvironment>>,
  context: MantadRemoteContext,
  args: {
    assessChatRestart?: boolean
    force?: MantadUpdateForce
    signal?: AbortSignal
    localMantadDir?: string
    admitRecord?: MantadDeployOptions['admitRecord']
  }
): Promise<MantadManagedDeployResult> {
  const { signal } = args
  // Windows can idle out a loopback WSL distro mid-upload; keep it running for this update.
  const hold = await holdWslForSshUpgrade(context, signal)
  try {
    signal?.throwIfAborted()
    const { countFirst, ...recount } = updateTerminalCounts((options) =>
      collectManagedTerminalCensus(userDataPath, environment, context.activationRecord, undefined, {
        ...options,
        assessChatRestart: args.assessChatRestart && options.closeAdmissionForMs !== 0
      })
    )
    const census = await countFirst()
    const localMantadDir =
      args.localMantadDir ?? (await materializeMantadArtifact(context.serverTarget, { signal }))
    const slot = managedMantadSlot(context, deployment.remotePort, signal)
    const { result, localMantadDir: deployedDir } = await deployMantadForHost({
      ...slot,
      localMantadDir,
      target: context.serverTarget,
      census,
      ...recount,
      censusRecord: context.activationRecord,
      force: args.force,
      appVersion: getAppEnvironment().getVersion(),
      ...(args.admitRecord ? { admitRecord: args.admitRecord } : {})
    })
    if (result.outcome === 'installed-not-activated') {
      const deferral = {
        outcome: 'deferred' as const,
        candidateVersion: result.fullVersion,
        code: result.code,
        reason: result.reason,
        ...(result.firstBlockingChatTitle
          ? { firstBlockingChatTitle: result.firstBlockingChatTitle }
          : {}),
        ...(result.liveTerminals !== undefined ? { liveTerminals: result.liveTerminals } : {}),
        // Force may override policy deferrals, including a newer host build.
        forceable:
          isForceableMantadDeferral(result) || result.code === MANTAD_ACTIVATION_POLICY_REFUSED_CODE
      }
      // Policy refusal is final for this host, not a transient update to retry.
      if (result.code !== MANTAD_ACTIVATION_POLICY_REFUSED_CODE) {
        recordManagedMantadUpdateDeferral(environment.id, deferral, context.activationRecord)
      }
      await pruneSupersededMantadCandidates(slot, context.serverTarget, result.fullVersion)
      return deferral
    }
    clearManagedMantadUpdateDeferral(environment.id)
    const alreadyActive = result.outcome === 'already-active'
    const managed = { environmentId: environment.id, hostLabel: context.target.label }
    const started = alreadyActive && (await wakeAlreadyActiveMantad(slot, managed))
    const readiness = await probeManagedMantadReadiness(
      context,
      deployedDir,
      result.fullVersion,
      signal
    )
    await pruneManagedMantadVersions({
      slot,
      serverTarget: context.serverTarget,
      activeVersion: result.fullVersion,
      readiness
    })
    const updated = await refreshMaintainedMantadPairing(userDataPath, environment.id, readiness)
    if (started || result.outcome !== 'already-active') {
      await followLaunchedServerPort(userDataPath, environment.id)
    }
    return {
      outcome: result.outcome === 'already-active' ? 'already-current' : 'updated',
      environment: redactRuntimeEnvironment(updated),
      activeVersion: result.fullVersion
    }
  } finally {
    hold?.release()
  }
}
