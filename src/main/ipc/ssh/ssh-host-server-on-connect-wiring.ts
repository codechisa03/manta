import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  getManagedMantadFenceEnvironmentId,
  managedMantadServerName
} from '../../../shared/remote-runtime/ssh/managed-mantad-ssh-owner'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { findMantadMigrationSourceCutoverForTarget } from '../../persistence/migrating-mantad-catalog/cutover-journals/mantad-migration-cutover-journal'
import { abandonMantadConversion } from '../../managed-server/migration/cutover/mantad-conversion-abandon'
import { retainMantadMigrationSource } from '../../persistence/migrating-mantad-catalog/retained-source/mantad-migration-source-retention'
import { enableMovedMantadAutomationsForTarget } from '../../persistence/migrating-mantad-catalog/retained-source/mantad-migration-moved-automations'
import { hasMantadTemplate } from '../../mantad/artifact-slots/mantad-artifact-materializer'
import { isMantadHostUnavailableFixableOnHost } from '../../mantad/diagnostics/mantad-host-unavailable'
import { managedServerUpdateDeps } from '../../ssh/host-server/managed-server-update-deps'
import { ensureMantadManagedTunnel } from '../../managed-server/lifecycle/mantad-managed-tunnel'
import { verifyMantadManagedServing } from '../../managed-server/lifecycle/mantad-managed-serving-verify'
import { convertSshTargetToManagedMantad } from '../../managed-server/lifecycle/mantad-runtime-conversion'
import {
  mantadMigrationDestinationFor,
  mantadServerAutomationEnablerFor,
  mantadServerFolderCatalogFor,
  mantadServerRepositoriesFor
} from '../../managed-server/lifecycle/mantad-runtime-conversion-wiring'
import { createManagedMantadEnvironment } from '../../managed-server/lifecycle/mantad-runtime-deployment'
import type { HostServerOnConnectDeps } from '../../ssh/host-server/ssh-host-server-on-connect'
import {
  censusSshHostRelaysBeforeSession,
  relayTerminalsOnConnect
} from '../../ssh/legacy-relay/endpoints/ssh-host-relay-terminals-on-connect'
import { requireManagedMantadInfrastructure } from '../../managed-server/lifecycle/mantad-managed-runtime-context'
import { censusHostRelayTerminalsFor } from '../../ssh/legacy-relay/endpoints/ssh-host-relay-census-for-target'
import { setSshHostServerStatus } from '../../ssh/host-server/ssh-host-server-status'
import { trackSshHostServerEvent } from '../../ssh/host-server/ssh-host-server-telemetry'
import { knownSshHostPlatform } from '../../ssh/remote-host/ssh-host-platform-memo'
import { knownMantadTunnelTransport } from '../../managed-server/lifecycle/mantad-tunnel-transport-memo'
import { getSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import { releaseUnreachableMantadSetup } from '../../managed-server/migration/cutover/mantad-unreachable-setup-release'
import { broadcastSshState } from './ssh-renderer-broadcast'
import { connectInFlight } from './ssh-connect-attempt-registry'
import { startLegacyRelayBridge } from '../../ssh/legacy-relay/bridge/legacy-relay-bridge-loaded'
import { isBridgeableLease } from '../../ssh/legacy-relay/bridge/legacy-relay-bridge-leases'

export function hostServerOnConnectDeps(userDataPath: string): HostServerOnConnectDeps {
  const registry = getSshTargetRegistryStore()!
  const claims = registry.getMantadRuntimeClaims()
  const store = registry.getMantadMigrationSource()
  const appVersion = getAppEnvironment().getVersion()
  const isRegistered = async (environmentId: string): Promise<boolean> =>
    (await listEnvironments(userDataPath)).some((entry) => entry.id === environmentId)
  return {
    // A fence alone may be unfinished setup; only registered servers count.
    managedEnvironmentId: async (target) => {
      const environmentId = getManagedMantadFenceEnvironmentId(target)
      return environmentId && (await isRegistered(environmentId)) ? environmentId : null
    },
    ensureTunnel: async (environmentId) => {
      await ensureMantadManagedTunnel(userDataPath, environmentId)
    },
    ensureServing: (environmentId) => verifyMantadManagedServing(userDataPath, environmentId),
    retainCommittedSource: async (target) => {
      const head = findMantadMigrationSourceCutoverForTarget(userDataPath, target.id)
      if (head?.phase !== 'destination-committed') {
        return 0
      }
      await retainMantadMigrationSource(userDataPath, head.migrationId, store)
      // Retry what earlier connects could not reach the server to re-enable.
      const environment = (await listEnvironments(userDataPath)).find(
        (entry) => entry.id === head.destinationEnvironmentId
      )
      return environment
        ? enableMovedMantadAutomationsForTarget(
            userDataPath,
            target.id,
            mantadServerAutomationEnablerFor(environment)
          )
        : 0
    },
    hasTemplate: hasMantadTemplate,
    recordedUnavailable: (target) =>
      target.managedServerUnavailable?.appVersion === appVersion
        ? target.managedServerUnavailable.reason
        : null,
    recordUnavailable: (target, reason) => {
      if (!isMantadHostUnavailableFixableOnHost(reason)) {
        registry.updateTarget(target.id, { managedServerUnavailable: { reason, appVersion } })
      }
    },
    ...managedServerUpdateDeps(userDataPath),
    isEmptyHost: (target) => {
      // An interrupted empty-host deploy passes its own claim, recorded by its provisioning intent.
      const environmentId = getManagedMantadFenceEnvironmentId(target)
      return claims.preflight(
        target.id,
        environmentId
          ? { environmentId, recorded: target.mantadProvisioning !== undefined }
          : undefined
      ).claimable
    },
    relayTerminals: (target) =>
      relayTerminalsOnConnect({
        store,
        targetId: target.id,
        censusHost: async () =>
          censusSshHostRelaysBeforeSession(
            await requireManagedMantadInfrastructure().connectionManager.connect(target),
            target.id
          )
      }),
    deploy: (target) =>
      createManagedMantadEnvironment(userDataPath, {
        name: target.mantadProvisioning?.name ?? managedMantadServerName(target),
        sshTargetId: target.id
      }),
    convert: async (target, hostProof) => {
      // COMPAT(legacy-relay-bridge): find the panes old relays still run before the tabs remount.
      if (hostProof?.bridged) {
        await startLegacyRelayBridge(target.id)
      }
      const converted = await convertSshTargetToManagedMantad(userDataPath, {
        sshTargetId: target.id,
        name: managedMantadServerName(target),
        // The connect's own census already answered; a conversion before any session reuses it.
        censusHost: (host) =>
          hostProof ? Promise.resolve(hostProof) : censusHostRelayTerminalsFor(host)(),
        isBridgedPaneLease: isBridgeableLease,
        // Releasing the direct session here would cancel the connect that requested conversion.
        destinationFor: mantadMigrationDestinationFor,
        serverRepositoriesFor: mantadServerRepositoriesFor,
        serverFolderCatalogFor: mantadServerFolderCatalogFor,
        serverAutomationEnablerFor: mantadServerAutomationEnablerFor
      })
      // A quiet retry's refusal is not the user's attempt, so it keeps their consent.
      const quiet = connectInFlight.get(target.id)?.quiet?.active === true
      if (converted.outcome === 'converted' || (converted.outcome === 'refused' && !quiet)) {
        // Move-anyway consent covers one attempt; retain it on failure so held-fence verification can resume.
        registry.updateTarget(target.id, { managedServerLeaveBehind: undefined })
      }
      return converted
    },
    abandonDeploy: async (target) => {
      const environmentId =
        getManagedMantadFenceEnvironmentId(target) ??
        getManagedMantadFenceEnvironmentId(registry.getTarget(target.id))
      if (environmentId && !(await isRegistered(environmentId))) {
        claims.release(target.id, environmentId)
        await claims.flush()
      }
    },
    hasUnfinishedConversion: (target) => {
      const head = findMantadMigrationSourceCutoverForTarget(userDataPath, target.id)
      return (
        head !== null &&
        !head.supersedesMigrationId &&
        (head.phase === 'source-fenced' || head.phase === 'destination-staged')
      )
    },
    abandonConversion: async (target) => {
      await abandonMantadConversion({
        userDataPath,
        store,
        claims,
        targetId: target.id,
        destinationFor: mantadMigrationDestinationFor
      })
    },
    isFencedBeforeStaging: (target) =>
      findMantadMigrationSourceCutoverForTarget(userDataPath, target.id)?.phase === 'source-fenced',
    releaseUnreachableSetup: (target) =>
      releaseUnreachableMantadSetup({ userDataPath, claims, targetId: target.id }),
    // Read at report time: a deploy or conversion learns the platform while the decision runs.
    report: (target, event) =>
      trackSshHostServerEvent(
        event,
        knownSshHostPlatform(target.id),
        knownMantadTunnelTransport(target.id)
      ),
    progress: (target, phase) => {
      // Cancelled decisions keep running; their progress must not revive connection status.
      const attempt = connectInFlight.get(target.id)
      if (!attempt || attempt.quiet?.active) {
        return
      }
      setSshHostServerStatus(target.id, { kind: 'setting-up', phase })
      broadcastSshState(target.id, {
        targetId: target.id,
        status: 'connecting',
        error: null,
        reconnectAttempt: 0
      })
    }
  }
}
