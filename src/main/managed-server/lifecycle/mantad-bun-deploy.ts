/** Deploys a Bun server over SSH only with its Node partner installed first, and settles on Node if Bun cannot serve. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  mayRunMantadOnBun,
  mantadRuntimePairOf
} from '../../../shared/remote-runtime/mantad-distribution/mantad-runtime-fallback'
import { MANTAD_VERSION_FILENAME } from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import { errorMessage } from '../../../shared/errors/error-message'
import { materializeMantadArtifact } from '../../mantad/artifact-slots/mantad-artifact-materializer'
import { readMantadBunTemplate } from '../../mantad/artifact-slots/mantad-bun-template'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import type { MantadHostTarget } from '../install/mantad-host-transport'
import type { MantadRemoteContext } from '../install/mantad-remote-context'
import type { MantadActivationRecord } from '../activation/mantad-activation-record'
import { readMantadActivationRecord } from '../activation/mantad-activation-record-store'
import {
  noteMantadBunFailure,
  readMantadRuntimeFallbackState,
  recordMantadRuntimePair
} from '../activation/mantad-runtime-fallback-store'
import { mantadNodeRuntimeInstallOptions } from '../install/mantad-node-runtime-install-options'
import {
  deployMantad,
  type MantadDeployOptions,
  type MantadDeployResult
} from '../install/mantad-remote-deploy'
import { installMantadBundle } from '../install/mantad-remote-install'
import { preflightInstalledMantad } from '../install/mantad-remote-preflight'
import { MANTAD_INSTALL_MODEL } from '../install/remote-install-model'
import { computeRemoteInstallDir } from '../install/remote-versioned-install'
import { withReclaimableMantadFence } from './mantad-managed-wake'

type DeployInput = MantadDeployOptions &
  Required<Pick<MantadDeployOptions, 'localMantadDir' | 'target'>>

/** The result, with the bundle the host was left on or offered last. */
type RuntimeDeploy = { result: MantadDeployResult; localMantadDir: string }

/** `localMantadDir` is the Node bundle, which is also what every host without a Bun offer gets. */
export async function deployMantadForHost(input: DeployInput): Promise<RuntimeDeploy> {
  const deploy = async (localMantadDir: string): Promise<RuntimeDeploy> => ({
    result: await deployMantad({ ...input, localMantadDir }),
    localMantadDir
  })
  const node = (): Promise<RuntimeDeploy> => deploy(input.localMantadDir)
  const template = await readMantadBunTemplate(input.target)
  if (!template || input.host.os !== 'linux') {
    return node()
  }
  const { bunVersion } = template
  const state = await readMantadRuntimeFallbackState(input)
  if (!state || !mayRunMantadOnBun(state, bunVersion)) {
    return node()
  }
  const bunDir = await materializeMantadArtifact(input.target, {
    templateDir: template.templateDir,
    signal: input.signal
  })
  const [bun, nodeVersion] = await Promise.all([bunDir, input.localMantadDir].map(slotVersion))
  const { active } = await readMantadActivationRecord(input)
  if (active !== bun || !mantadRuntimePairOf(state, bun)) {
    const refusal = await installNodePartner(input, nodeVersion)
    if (refusal) {
      console.warn(`[mantad] ${input.conn.getTarget().label} stays on the Node server: ${refusal}`)
      return node()
    }
    // Fenced, so it cannot overwrite a failure another desktop is recording.
    const paired = await withReclaimableMantadFence(
      input,
      () => recordMantadRuntimePair(input, { bun, node: nodeVersion, bunRuntime: bunVersion }),
      () => false
    )
    if (!paired) {
      return node()
    }
  }
  const deployed = await deploy(bunDir)
  const { result } = deployed
  if (result.outcome !== 'installed-not-activated') {
    return deployed
  }
  // An unanswered check says nothing about the build; the next connect asks again.
  if (!result.startCheckFailed || result.code === 'mantad_candidate_preflight_unanswered') {
    // The same Manta version already serves on Node, so there is no update to hold back.
    return active === nodeVersion ? node() : deployed
  }
  console.warn(
    `[mantad] Bun server ${bun} failed on ${input.conn.getTarget().label}: ${result.reason}`
  )
  await withReclaimableMantadFence(
    input,
    () =>
      noteMantadBunFailure(input, bun, { kind: 'conclusive', reason: result.reason }, warnUnsaved),
    () => null
  )
  return node()
}

/** Both directories were just verified by the artifact store, marker included. */
async function slotVersion(localMantadDir: string): Promise<string> {
  return (await readFile(join(localMantadDir, MANTAD_VERSION_FILENAME), 'utf8')).trim()
}

function warnUnsaved(error: unknown): void {
  console.warn('[mantad] Could not save the host runtime choice:', error)
}

/** Null once the Node build is installed and proved it loads on this host. */
async function installNodePartner(input: DeployInput, fullVersion: string): Promise<string | null> {
  const remoteInstallDir = computeRemoteInstallDir(
    MANTAD_INSTALL_MODEL,
    input.remoteHome,
    fullVersion
  )
  const cacheRoot =
    input.runtimeCacheRoot ?? join(getAppEnvironment().getPath('userData'), 'mantad-artifacts')
  try {
    await installMantadBundle(
      { ...input, ...mantadNodeRuntimeInstallOptions(input.target, cacheRoot, input) },
      fullVersion,
      remoteInstallDir
    )
    await preflightInstalledMantad({ ...input, remoteInstallDir, fullVersion })
    return null
  } catch (error) {
    input.signal?.throwIfAborted()
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return `its Node partner could not be installed or loaded: ${errorMessage(error)}`
  }
}

/** This build as the host has it: a Bun server whose Node partner is the bundled one is already current. */
export async function installedFormOfMantad(
  context: MantadRemoteContext<MantadHostTarget>,
  record: MantadActivationRecord,
  bundled: string | null
): Promise<string | null> {
  // Partners share an Manta version, so a host on another one needs no further read.
  if (
    !bundled ||
    !record.active ||
    record.active === bundled ||
    record.activeAppVersion !== getAppEnvironment().getVersion() ||
    context.host.os !== 'linux'
  ) {
    return bundled
  }
  const state = await readMantadRuntimeFallbackState({ ...context, conn: context.connection })
  const pair = state && mantadRuntimePairOf(state, record.active)
  return pair?.node === bundled ? pair.bun : bundled
}
