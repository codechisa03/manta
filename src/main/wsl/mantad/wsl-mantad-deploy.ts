import {
  endMantadLaunchBlockStreaksOn,
  mantadRecoveryRefusalError
} from '../../managed-server/activation/mantad-launch-blocked'
import type { WslMantadLaunch, WslMantadDeployOptions } from './wsl-mantad-launch-contract'
/** Reuses SSH installation, activation journals/fences and admission over wsl.exe. The connection pairs through the reported loopback port. */
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { MANTAD_MANAGED_REMOTE_PORT } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import type { ServeReadiness } from '../../server/serve-readiness'
import { recoverInterruptedMantadActivation } from '../../managed-server/activation/mantad-activation-recovery'
import { readMantadActivationRecord } from '../../managed-server/activation/mantad-activation-record-store'
import { materializeMantadArtifact } from '../../mantad/artifact-slots/mantad-artifact-materializer'
import type { MantadHostTransport } from '../../managed-server/install/mantad-host-transport'
import { mantadBoundPort } from '../../managed-server/lifecycle/mantad-managed-bound-port'
import { managedMantadSlot } from '../../managed-server/lifecycle/mantad-managed-runtime-context'
import { isWaitingMantadUpdateDeferral } from '../../managed-server/lifecycle/mantad-managed-auto-update'
import { clearMantadUpdateFailedThisLaunch } from '../../managed-server/lifecycle/mantad-managed-update-failure-memory'
import type { MantadUpdateIntent } from '../../managed-server/lifecycle/mantad-managed-update-decision'
import type { MantadActivationRecord } from '../../managed-server/activation/mantad-activation-record'
import { errorMessage } from '../../../shared/errors/error-message'
import { pruneWslMantadVersionsUntilClean } from './wsl-mantad-version-gc-memo'
import { pruneSupersededMantadCandidates } from '../../managed-server/lifecycle/mantad-managed-version-gc'
import { wakeAlreadyActiveMantad } from '../../managed-server/lifecycle/mantad-already-active-wake'
import { MantadActiveReadinessError } from '../../managed-server/activation/mantad-active-readiness'
import { WslDistroNotRunningError } from './wsl-mantad-connection-errors'
import { refuseUninstalled } from './wsl-mantad-install-refusal'
import {
  deployMantad,
  type MantadDeployOptions
} from '../../managed-server/install/mantad-remote-deploy'
import { isWslMoveUnderwayOnHost } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves'
import { readLocalFullVersion } from '../../managed-server/install/remote-versioned-install'
import { createWslDistroHolder } from '../discovery/wsl-distro-holder'

import { defaultWslMantadEnvironmentId, wslMantadHostTarget } from './wsl-mantad-environment-id'
import {
  readWslDistroRegistryIdShared,
  rereadWslDistroRegistryIdShared
} from '../discovery/wsl-distro-registry-id'
import type { WslMantadHostTarget } from './wsl-mantad-host-target'
import { createWslMantadHostTransport } from './wsl-mantad-host-transport'
import { holdWslDistroWithContext } from './wsl-mantad-held-context'
import { deployWslMantadWithOneFence } from './wsl-mantad-one-fence-deploy'
import { removeFailedFreshWslMantadInstall } from './wsl-mantad-failed-install-removal'
import { probeWslActiveMantad, readWslMantadPid } from './wsl-mantad-active-probe'
import { relaunchUnlessMoveReady } from './wsl-mantad-host-relaunch'
import { wslMantadConnectStateHints } from './wsl-mantad-connect-state-snapshot'
import { readWslMantadIncumbent, type WslMantadIncumbent } from './wsl-mantad-incumbent'
import { adoptUnrecordedWslMantad } from './wsl-mantad-instance-adoption'
import {
  admitWslMantadLaunch,
  readRestoredWslMantadRecord,
  recordWslMantadUpdateFailure,
  wslMantadDeferredUpdate,
  wslMantadDeferralFailure,
  wslMantadDeployPolicy
} from './wsl-mantad-update-admission'
import { withLeftoversSetAside } from './wsl-mantad-set-aside-leftovers'
import { withOwnBuildLaunchEnv } from './wsl-mantad-own-build-launch-env'
import { WSL_NODE_RUNTIME_DOWNLOAD_BUDGET } from '../execution/wsl-node-runtime-download-budget'

/** Until the persisted deployment record assigns one, the environment is keyed per distro. */
export { defaultWslMantadEnvironmentId }
const userDataPath = (): string => getAppEnvironment().getPath('userData')

export async function deployAndLaunchWslMantad(
  distro: string,
  options: WslMantadDeployOptions = {}
): Promise<WslMantadLaunch> {
  const name = distro.trim()
  if (!name) {
    throw new Error('A WSL distro name is required')
  }
  const target = wslMantadHostTarget(name, options)
  const conn = options.createTransport?.(target) ?? createWslMantadHostTransport({ target })
  try {
    return await launchOverTransport(name, target, withLeftoversSetAside(conn, options), options)
  } finally {
    conn.dispose?.()
  }
}

async function launchOverTransport(
  name: string,
  target: WslMantadHostTarget,
  transport: MantadHostTransport,
  options: WslMantadDeployOptions
): Promise<WslMantadLaunch> {
  const { signal } = options
  let ownBuildVersion: string | null = null
  // Set by the serving probe; readyLaunch reads the pid itself for any other version.
  let probed: { fullVersion: string; pid: number | null } | null = null
  const conn = withOwnBuildLaunchEnv(transport, () => ownBuildVersion)
  // Acquire a holder before launch or WSL can idle-stop mantad's distro.
  const holder = options.holder ?? createWslDistroHolder({ userDataPath: userDataPath() })
  // Read GUID alongside deploy; failure leaves the record without one.
  let distroId = (options.readRegistryId ?? readWslDistroRegistryIdShared)(name).catch(() => null)
  // No starting-distro stage: the Add boots a cold distro and says so before this; holding one never boots it.
  const first = await holdWslDistroWithContext(name, target, conn, holder, options)
  const { connectState, launchIdentity } = first
  let context = first.context
  const hints = wslMantadConnectStateHints(connectState, context.activationRecord)
  const slot = managedMantadSlot(context, MANTAD_MANAGED_REMOTE_PORT, signal)
  const recovery = await recoverInterruptedMantadActivation(slot, connectState ?? undefined)
  if (recovery.outcome === 'pending' || recovery.outcome === 'refused') {
    // A guard refusal keeps its verdict, so a lasting one ends the retry ladder.
    throw mantadRecoveryRefusalError(recovery)
  }
  if (recovery.outcome === 'recovered') {
    context = { ...context, activationRecord: await readMantadActivationRecord(slot) }
  }
  // Adopt unrecorded mantad before deploy/wake or its instance lock blocks launch.
  const adoption = await adoptUnrecordedWslMantad(
    slot,
    context.activationRecord,
    undefined,
    hints.instanceLock(context.activationRecord)
  )
  if (adoption.outcome === 'adopted') {
    context = { ...context, activationRecord: adoption.record }
  }
  await refuseUninstalled(name, options, holder, launchIdentity, context)
  options.onStage?.('installing-server')
  const localMantadDir = await materializeMantadArtifact(context.serverTarget, {
    signal,
    trustVerificationRecord: true,
    ...(options.templateDir ? { templateDir: options.templateDir } : {})
  })
  const appVersion = getAppEnvironment().getVersion()
  const candidateVersion = readLocalFullVersion(localMantadDir)
  ownBuildVersion = candidateVersion
  const failureHost = { kind: 'wsl', id: target.id } as const
  const intent = options.intent ?? 'connect'
  const admit = (record: MantadActivationRecord, admitIntent: MantadUpdateIntent) =>
    admitWslMantadLaunch(
      {
        slot,
        record,
        candidateVersion,
        appVersion,
        host: failureHost,
        intent: admitIntent,
        moveRunning: isWslMoveUnderwayOnHost(userDataPath(), name)
      },
      name,
      readyLaunch
    )
  const admitted = await admit(context.activationRecord, intent)
  if ('outcome' in admitted) {
    return admitted
  }
  context = { ...context, activationRecord: admitted }
  const incumbentVersion = context.activationRecord.active
  // Only version changes need incumbent census; same-version connects deploy as no-ops.
  const incumbent: WslMantadIncumbent | null =
    incumbentVersion && incumbentVersion !== candidateVersion
      ? await (options.readIncumbent ?? readWslMantadIncumbent)({
          context,
          slot,
          paired: options.pairedOffer ?? null,
          assessChatRestart: intent !== 'connect',
          candidateVersion
        })
      : null
  const deployOnce = (extra: Partial<MantadDeployOptions>) =>
    deployMantad({
      ...slot,
      conn,
      localMantadDir,
      target: context.serverTarget,
      ...wslMantadDeployPolicy(context, appVersion, intent, options.pastLiveTerminals),
      ...(incumbent
        ? {
            census: incumbent.census,
            recountCensus: incumbent.recount,
            releaseIncumbentAdmission: incumbent.releaseAdmission
          }
        : {}),
      appVersion,
      recordedNodeRuntimeProbe: true,
      localWslHost: true,
      nodeRuntimeDownload: WSL_NODE_RUNTIME_DOWNLOAD_BUDGET,
      onInstallLockWait: options.onInstallLockWait,
      ...extra
    }).catch((error: unknown) => {
      if (!signal?.aborted) {
        recordWslMantadUpdateFailure(failureHost, incumbentVersion, {
          code: 'mantad_update_failed',
          reason: errorMessage(error)
        })
      }
      throw error
    })
  const { deployed, woken } = await deployWslMantadWithOneFence(
    slot,
    deployOnce,
    hints.deployPreRead(context.activationRecord)
  )
  if (deployed.outcome === 'installed-not-activated') {
    await removeFailedFreshWslMantadInstall(slot, deployed)
    const failure = wslMantadDeferralFailure(deployed)
    recordWslMantadUpdateFailure(failureHost, incumbentVersion, failure)
    const restored =
      incumbentVersion && failure ? await readRestoredWslMantadRecord(slot, incumbentVersion) : null
    if (restored) {
      // After rollback proof, serve the restored incumbent on this connect too.
      const retried = await admit(restored, 'connect')
      if ('outcome' in retried) {
        return retried
      }
    }
    const deferredUpdate = await wslMantadDeferredUpdate(slot, deployed, appVersion, {
      version: incumbentVersion,
      census: incumbent?.census
    })
    // Live-terminal deferrals keep the incumbent serving until Update/Force.
    if (
      incumbentVersion &&
      incumbent?.readiness &&
      isWaitingMantadUpdateDeferral(deployed.code) &&
      // Another client may have activated since census; refuse stale incumbent assumptions.
      (await readMantadActivationRecord(slot)).active === incumbentVersion
    ) {
      const serving = {
        fullVersion: incumbentVersion,
        readiness: incumbent.readiness
      }
      await pruneSupersededMantadCandidates(slot, context.serverTarget, deployed.fullVersion)
      return { ...(await readyLaunch(serving)), deferredUpdate }
    }
    const launchBlocked = incumbent?.launchBlocked
    return {
      outcome: 'deferred',
      distro: name,
      ...deferredUpdate,
      ...(launchBlocked ? { launchBlocked } : {})
    }
  }
  clearMantadUpdateFailedThisLaunch(failureHost)
  options.onStage?.('connecting')
  const probe = async () => {
    const answer = await probeWslActiveMantad(context, localMantadDir, deployed.fullVersion, signal)
    probed = { fullVersion: deployed.fullVersion, pid: answer.pid }
    return answer
  }
  let served: Awaited<ReturnType<typeof probe>>
  if (deployed.outcome !== 'already-active') {
    served = await probe()
  } else {
    // A stopped distro ended the active slot with it; the one-fence deploy already woke it.
    await (woken ? null : wakeAlreadyActiveMantad(slot))
    // Why once more: on a distro still booting, the mantad the wake saw serving can exit before
    // the probe; that is a stopped slot to start, not a failed connect.
    served = await probe().catch(async (error: unknown) => {
      if (!(error instanceof MantadActiveReadinessError) || error.verdict !== 'exited') {
        throw error
      }
      // A `wsl --shutdown` during a no-boot connect must not be undone by this second wake.
      if (options.requireRunning && !(await options.requireRunning())) {
        throw new WslDistroNotRunningError(name)
      }
      await wakeAlreadyActiveMantad(slot)
      return probe()
    })
  }
  const relaunch = await relaunchUnlessMoveReady({
    environmentId: target.id,
    context,
    slot,
    fullVersion: deployed.fullVersion,
    paired: options.pairedOffer ?? null,
    moveRunning: () => isWslMoveUnderwayOnHost(userDataPath(), name),
    readIncumbent: options.readIncumbent,
    launch: served.launch,
    connectDistroId: await distroId,
    rereadDistroId: () =>
      (distroId = (options.readRegistryId ?? rereadWslDistroRegistryIdShared)(name)),
    reprobe: probe
  })
  if (relaunch?.ready === false) {
    return { outcome: 'deferred', distro: name, ...relaunch.deferredUpdate }
  }
  const readiness = relaunch?.readiness ?? served.readiness
  await pruneWslMantadVersionsUntilClean(target.id, {
    slot,
    serverTarget: context.serverTarget,
    activeVersion: deployed.fullVersion,
    readiness
  })
  const ready = await readyLaunch({ fullVersion: deployed.fullVersion, readiness })
  return { ...ready, ...(relaunch?.deferredUpdate && { deferredUpdate: relaunch.deferredUpdate }) }

  async function readyLaunch(serving: {
    fullVersion: string
    readiness: ServeReadiness
  }): Promise<Extract<WslMantadLaunch, { outcome: 'ready' }>> {
    // Every ready connect ends here, adopted or already serving included: the host serves.
    endMantadLaunchBlockStreaksOn(transport)
    // The serving probe already read it; an admission that serves an incumbent did not.
    const pid =
      probed?.fullVersion === serving.fullVersion
        ? probed.pid
        : await readWslMantadPid(context, serving.fullVersion, signal)
    return {
      outcome: 'ready',
      distro: name,
      distroId: await distroId,
      port: mantadBoundPort(serving.readiness) ?? MANTAD_MANAGED_REMOTE_PORT,
      fullVersion: serving.fullVersion,
      pid,
      readiness: serving.readiness,
      ...launchIdentity,
      ...(adoption.outcome === 'adopted'
        ? { adoptedInstance: { version: adoption.version, pid: adoption.pid } }
        : {})
    }
  }
}
