import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  isMantadUncountedTerminalsDeferral,
  MANTAD_UPDATE_LEGACY_CHATS_CODE,
  MANTAD_UPDATE_TERMINALS_RUNNING_CODE
} from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import {
  getMantadSshDeployment,
  type KnownRuntimeEnvironment,
  type MantadSshDeploymentLink
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { getManagedMantadFenceEnvironmentId } from '../../../shared/remote-runtime/ssh/managed-mantad-ssh-owner'
import type { ServeReadiness } from '../../server/serve-readiness'
import { computeLocalMantadBuildHash } from '../install/mantad-local-build-hash'

import type { MantadHostTarget } from '../install/mantad-host-transport'
import type { MantadActivationRecord } from '../activation/mantad-activation-record'
import {
  admitConfirmedIncumbent,
  admitMantadRecordForIntent,
  type MantadUpdateIntent
} from './mantad-managed-update-decision'
import {
  type MantadTerminalCensus,
  UNVERIFIABLE_MANTAD_TERMINAL_CENSUS
} from '../../../shared/remote-runtime/mantad-lifecycle/mantad-terminal-census'
import { probeActiveMantadReadiness } from '../activation/mantad-active-readiness'
import { resolveMantadRemoteContext, type MantadRemoteContext } from '../install/mantad-remote-context'
import { MANTAD_INSTALL_MODEL } from '../install/remote-install-model'
import { computeRemoteInstallDir } from '../install/remote-versioned-install'
import {
  getSshConnectionManager,
  getSshTargetRegistryStore
} from '../../ssh/targets/ssh-target-registry'

const MANTAD_BIND_HOST = '127.0.0.1'

// Pinned slots must fail on absent markers rather than silently use host Node.
const MANAGED_MANTAD_LEGACY_NODE_PATH = ''

export function requireManagedMantadInfrastructure() {
  const targetStore = requireManagedMantadTargetStore()
  const connectionManager = getSshConnectionManager()
  if (!connectionManager) {
    throw new Error('SSH is unavailable on this client; this host’s Manta server is unverifiable.')
  }
  return { connectionManager, targetStore, claims: targetStore.getMantadRuntimeClaims() }
}

export function requireManagedMantadTargetStore() {
  const targetStore = getSshTargetRegistryStore()
  if (!targetStore) {
    throw new Error('SSH target state is unavailable; this host’s Manta server is unverifiable.')
  }
  return targetStore
}

export const WSL_HOST_SERVER_ACTION_MESSAGE =
  'Manta runs this server in a WSL distro for you. To stop it, remove the WSL host in Manta; to remove the host without contacting its distro, run `manta environment forget --environment <name> --yes`.'

export async function requireManagedMantadEnvironment(
  userDataPath: string,
  selector: string
): Promise<{ environment: KnownRuntimeEnvironment; deployment: MantadSshDeploymentLink }> {
  const environment = await resolveEnvironment(userDataPath, selector)
  const deployment = getMantadSshDeployment(environment)
  // #49180: a WSL host's server is stopped by removing the host, not by these SSH actions.
  if (environment.mantadDeployment?.kind === 'wsl') {
    throw new Error(WSL_HOST_SERVER_ACTION_MESSAGE)
  }
  if (!deployment || environment.connectionDependency !== 'ssh-tunnel') {
    throw new Error('This server is not managed through an mantad SSH deployment.')
  }
  return { environment, deployment }
}

export async function resolveLinkedMantadContext(
  environment: KnownRuntimeEnvironment,
  deployment: MantadSshDeploymentLink,
  signal?: AbortSignal
): Promise<MantadRemoteContext> {
  const { connectionManager, targetStore } = requireManagedMantadInfrastructure()
  const target = targetStore.getTarget(deployment.sshTargetId)
  if (
    !target ||
    target.generation !== deployment.sshTargetGeneration ||
    getManagedMantadFenceEnvironmentId(target) !== environment.id
  ) {
    throw new Error('The SSH registration for this host’s Manta server is no longer valid.')
  }
  const connection = await connectionManager.connect(target)
  return resolveMantadRemoteContext(target, connection, signal)
}

export function managedMantadSlot(
  context: MantadRemoteContext<MantadHostTarget>,
  port: number,
  signal?: AbortSignal
) {
  return {
    conn: context.connection,
    host: context.host,
    remoteHome: context.remoteHome,
    nodePath: MANAGED_MANTAD_LEGACY_NODE_PATH,
    userDataDir: context.userDataDir,
    bindHost: MANTAD_BIND_HOST,
    port,
    signal
  }
}

export function managedMantadInstallDir(
  context: MantadRemoteContext<MantadHostTarget>,
  version: string
): string {
  return computeRemoteInstallDir(
    MANTAD_INSTALL_MODEL,
    context.remoteHome,
    version,
    context.host.pathFlavor
  )
}

/** Accept readiness only from the build this client holds. */
export function probeManagedMantadReadiness(
  context: MantadRemoteContext<MantadHostTarget>,
  localMantadDir: string,
  fullVersion: string,
  signal?: AbortSignal
): Promise<ServeReadiness> {
  return probeActiveMantadReadiness(
    {
      conn: context.connection,
      host: context.host,
      remoteInstallDir: managedMantadInstallDir(context, fullVersion),
      signal
    },
    { buildHash: computeLocalMantadBuildHash(localMantadDir), fullVersion }
  )
}

export function managedMantadDeployPolicy(
  context: Pick<MantadRemoteContext<MantadHostTarget>, 'activationRecord'>,
  appVersion: string,
  intent: MantadUpdateIntent,
  /** Update anyway's confirmed incumbent: a build activated since then is refused. */
  confirmed?: { incumbentVersion: string | null }
): {
  census: MantadTerminalCensus
  recountCensus: () => Promise<MantadTerminalCensus>
  releaseIncumbentAdmission: () => Promise<void>
  censusRecord: MantadActivationRecord
  admitRecord: (record: MantadActivationRecord, candidateVersion: string) => string | null
} {
  // Only the active daemon can count sessions; guessing zero risks restarting live terminals.
  const census: MantadTerminalCensus = context.activationRecord.active
    ? UNVERIFIABLE_MANTAD_TERMINAL_CENSUS
    : { liveSessions: 0, startedSinceActivation: 0, daemonProtocolVersion: null }
  return {
    census,
    recountCensus: async () => census,
    releaseIncumbentAdmission: async () => {},
    censusRecord: context.activationRecord,
    // Only the fenced read can reject newer migrated state or rolled-back builds on this unlinked path.
    admitRecord: confirmed
      ? admitConfirmedIncumbent(
          admitMantadRecordForIntent(intent, appVersion),
          confirmed.incumbentVersion
        )
      : admitMantadRecordForIntent(intent, appVersion)
  }
}

// The planner still requires the specific confirmation for each kind of hold.
export function isForceableMantadDeferral(deferral: { code: string; forceable?: true }): boolean {
  return (
    deferral.code === MANTAD_UPDATE_TERMINALS_RUNNING_CODE ||
    deferral.code === MANTAD_UPDATE_LEGACY_CHATS_CODE ||
    (deferral.forceable === true && isMantadUncountedTerminalsDeferral(deferral.code))
  )
}
