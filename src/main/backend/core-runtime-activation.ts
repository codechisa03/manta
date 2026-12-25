import { scheduleRebootRecovery } from '../startup/pty-startup/reboot-recovery'
import type { BackendCoreHost } from './core-runtime'
import type { MantadHandle } from '../mantad/serve-startup/mantad-start-contract'
import type { BackendCoreProfileShutdown } from './core-profile-shutdown'
import { prepareBackendDaemon } from './core-daemon-startup'
import { prepareWorktreeRemovalsForStore } from '../workspaces/removal/worktree-removal-records-load'
import { worktreeRemovalLifetime } from '../workspaces/removal/worktree-removal-lifetime'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  describeMantadBindExposure,
  resolveMantadBindHost
} from '../../shared/remote-runtime/mantad-lifecycle/mantad-bind-address'
import {
  startMantadAgentSessionRecordStoreOpen,
  stopMantadStructuredAgentSessions
} from '../mantad/host-lifecycle/mantad-lifecycle'
import type { BackendServiceCleanup } from './service-composition'
import { closeRemoteServerUpdater } from '../runtime/hosts/management/remote-server-updater'
import { bindMantadStopTerminalAdmission } from '../mantad/host-lifecycle/managed-stop/mantad-stop-terminal-admission'
import { beginMantadIdleExit } from '../mantad/host-lifecycle/idle-exit/mantad-managed-idle-exit-host'
import {
  mantadSchedulersKeepHostBusy,
  startMantadSchedulers
} from '../mantad/host-runtime/mantad-schedulers'
import {
  changedAiVaultSearchSettings,
  type AiVaultSearchSettings
} from '../../shared/ai-vault/search/ai-vault-search-settings'
import { adoptWslHostLoginEnvironmentLogged } from '../mantad/host-runtime/mantad-wsl-host-login-environment'
import { createMantadStartupTimingForHost } from '../mantad/diagnostics/mantad-startup-timing'
import { restoreMantadTerminalAuthority } from '../mantad/host-runtime/mantad-restored-terminal-authority'
import { installMantadFeatureReadiness } from '../runtime/rpc/startup/mantad-readiness'
import { registerRuntimeMetadataCleanup } from './runtime-metadata-cleanup'
import { setGiteaApiBaseUrlResolver } from '../gitea/auth-config'
import { isAgentStatusHooksEnabled } from '../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  commitMantadCandidateWithHealth,
  mantadCandidateUncommitted
} from '../mantad/host-lifecycle/mantad-supervisor-channel'
import { installMantadConnectorHost } from '../mantad/mantad-manta-account'
import {
  attachMantadRuntimeServices,
  installMantadDaemonProviderRelayRoute,
  maintainMantadOrchestrationDbAtQuit,
  publishMantadRuntimeGraph,
  registerMantadRuntimeShutdownSteps,
  repairMantadDuplicatePtyPanes,
  startMantadHostSearchAndModels,
  startMantadManagedRuntimeReleases,
  sweepMantadWorktreeTrash
} from '../mantad/host-runtime/mantad-runtime-attachments'

export async function activateBackendRuntime(
  host: BackendCoreHost,
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  profileShutdown: BackendCoreProfileShutdown,
  setObservabilityCleanup: (close: () => Promise<void>) => void
): Promise<Pick<MantadHandle, 'readiness'>> {
  const { time: timed, report } = createMantadStartupTimingForHost(host.onProgress)
  // Overlap login-shell probing with imports and store startup.
  const loginEnvironment = adoptWslHostLoginEnvironmentLogged()
  const { ready: daemonStartup } = await prepareBackendDaemon(
    loginEnvironment,
    timed,
    registerCleanup
  )
  const { attachSharedRuntimeHostPorts, bindSharedRuntimeAgentHooks, createSharedMantaRuntime } =
    await import('./shared-runtime-construction')
  const { createMantadRuntimeRpcServer } = await import('../mantad/host-runtime/mantad-runtime-rpc')
  const { registerHeadlessPtyRuntime } = await import('../ipc/pty/register-headless-runtime')
  const { getLocalPtyProvider } = await import('../providers/pty/registry')
  const { installMantadObservability } = await import('../mantad/diagnostics/mantad-observability')
  setObservabilityCleanup(installMantadObservability())
  const { ServeReadinessPublisher } = await import('../server/serve-readiness')
  const { servePublishMode } = await import('../server/serve-pairing-readiness')
  const { buildMantadServeReadiness } = await import('../mantad/serve-startup/mantad-serve-readiness')
  const { createMantadProfileStateStartup } =
    await import('../mantad/profile-state/mantad-profile-state-startup')
  const { daemonOwnsFreshPersistentPtys, getDaemonProvider } =
    await import('../daemon/providers/lifecycle/daemon-provider-state')
  const { resolveDaemonSessionScrollbackRows } =
    await import('../daemon/sessions/daemon-session-scrollback-window')
  const { collectMantadHealth } = await import('../mantad/diagnostics/mantad-health')
  const { agentHookServer } = await import('../agent-hooks/server/agent-hook-server')
  await import('../agent-hooks/installation/managed-agent-hook-controls')
  const { installHookStatusSessionTabsRepublish } =
    await import('../agent-hooks/runtime/hook-status-session-tabs-republish')
  const { startMantadAgentHookServer, startMantadManagedAgentHooks, stopMantadAgentListeners } =
    await import('../mantad/host-runtime/mantad-managed-agent-hooks')
  const { AgentStatusObservedPaneIdentities, AgentStatusObservedPaneIdentityCapture } =
    await import('../runtime/terminal/identity/agent-status-observed-pane-identity')

  const { disposeWatcherProcessAndWait } =
    await import('../ipc/filesystem/watcher-process/parcel-watcher-process')

  let uninstallHookStatusRepublish = (): void => {}
  let uninstallObservedStatusIdentity = (): void => {}
  // Cleanups run in reverse: RPC, then recovery and watchers, then the final flush; the daemon
  // disconnect, registered above, runs last.
  const clearRuntimeMetadataAtStop = registerRuntimeMetadataCleanup(registerCleanup)
  // Registered early so it runs after every consumer of the orchestration database has stopped: a reclaim
  // commit while one still reads would rebuild its history caches on this thread.
  let returnFreePagesAtStop: (() => Promise<void>) | undefined
  registerCleanup(({ failed }) => (failed ? undefined : returnFreePagesAtStop?.()))
  registerCleanup(() => stopMantadAgentListeners(agentHookServer))
  registerCleanup(() => uninstallHookStatusRepublish())
  registerCleanup(() => uninstallObservedStatusIdentity())
  registerCleanup(profileShutdown.finalize)
  registerCleanup(stopMantadStructuredAgentSessions)
  registerCleanup(() => disposeWatcherProcessAndWait())
  // An update's download, staging and collection must not outlive the host that started them.
  registerCleanup(closeRemoteServerUpdater)
  const { startMantadDesktopPushService } = await import('../mantad/host-runtime/mantad-desktop-push')

  const runtimeUserDataPath = getAppEnvironment().getPath('userData')
  const { startEventLoopDelayProbe } = await import('../diagnostics/event-loop-delay-probe')
  startEventLoopDelayProbe('mantad', runtimeUserDataPath)
  await timed('cli-launcher', () => host.prepareCliLauncher()).catch((error: unknown) => {
    console.warn('[mantad] Could not prepare the profile CLI launcher', error)
  })
  const idleExitStartup = beginMantadIdleExit(runtimeUserDataPath)
  const { configureMantadSessionScanner } =
    await import('../mantad/host-runtime/mantad-session-scanner-idle')
  await configureMantadSessionScanner(runtimeUserDataPath)
  // Initialize sealing before Store load unseals protected settings.
  await timed('secret-store', () => host.prepareSecrets(runtimeUserDataPath))
  const { store: profileStore, authority: profileStateAuthority } = await timed('profile', () =>
    createMantadProfileStateStartup(runtimeUserDataPath, host)
  )
  profileShutdown.store = profileStore
  setGiteaApiBaseUrlResolver(() => profileStore.getSettings().giteaApiBaseUrl)
  await host.prepareFirstRunEducation?.(profileStore)
  installMantadDaemonProviderRelayRoute(daemonStartup, profileStore)
  const { installMantadUsageService } = await import('../mantad/host-runtime/mantad-usage-service')
  const usageClients = installMantadUsageService(profileStore, runtimeUserDataPath, registerCleanup)
  registerCleanup(() => worktreeRemovalLifetime.close())
  await timed('worktree-removals', () => prepareWorktreeRemovalsForStore(profileStore))
  const observedPaneIdentities = new AgentStatusObservedPaneIdentities()
  const observedStatusCapture = new AgentStatusObservedPaneIdentityCapture(observedPaneIdentities)
  uninstallObservedStatusIdentity = observedStatusCapture.subscribe(agentHookServer)
  const { startMantadStats } = await import('../mantad/host-runtime/mantad-stats')
  const stats = startMantadStats(runtimeUserDataPath, agentHookServer, registerCleanup, profileStore)
  await startMantadAgentHookServer(agentHookServer, {
    env: host.agentHookEnv ?? 'production',
    userDataPath: runtimeUserDataPath,
    endpointNamespace: host.agentHookEndpointNamespace,
    statusHooksEnabled: isAgentStatusHooksEnabled(profileStore.getSettings()),
    holdIngress: mantadCandidateUncommitted()
  })

  // Reconcile, daemon and runtime all consume this environment.
  await timed('login-env-wait', () => loginEnvironment)
  const managedAgentHooks = startMantadManagedAgentHooks(
    profileStore,
    (enabled) => agentHookServer.setStatusHooksEnabled(enabled),
    registerCleanup
  )

  // Boots the chat writer during the daemon wait, after login env; restoration consumes this attempt.
  const { installLegacyJournalRetirementRelay } =
    await import('../native-chat/agent-session-journal/legacy-retirement/journal-legacy-retirement-relay')
  registerCleanup(installLegacyJournalRetirementRelay())
  const chatJournal = await startMantadAgentSessionRecordStoreOpen(profileStore)

  // Install the daemon provider before PTY handlers can route their first call.
  await daemonStartup

  // Runtime constructor callbacks use this index only after it is installed.
  let sessionSearch: { apply(settings: AiVaultSearchSettings): void; dispose(): void } | null = null
  const { mantadCodexAccountHomes } =
    await import('../mantad/account-launch/mantad-codex-account-homes')
  const getSettings = () => profileStore.getSettings()
  const codexAccountHomes = mantadCodexAccountHomes(getSettings, registerCleanup)

  // Gates open where each phase finishes today; RPC starts after all of them.
  const featureReadiness = installMantadFeatureReadiness()
  const { createMantadAccountServices } =
    await import('../mantad/account-launch/mantad-account-services')
  const accountLaunch = createMantadAccountServices({
    store: profileStore,
    setClaudeStatusLineListener: (listener) =>
      agentHookServer.setClaudeStatusLineListener(listener),
    registerCleanup,
    clientCodexHomes: codexAccountHomes
  })
  const { loadAgentSessionClaimSigner } =
    await import('../runtime/agent-session/ownership/agent-session-claim-identity')
  const { createMantadPairedEnvironmentOptions } =
    await import('../mantad/host-runtime/mantad-paired-environment-options')
  const pairedEnvironments = createMantadPairedEnvironmentOptions()
  // A headless host runs its connectors and automations from startup.
  await (await import('../runtime/construction/bot-subsystems-slot')).loadBotSubsystems()
  const getAdditionalCodexHomePaths = (): readonly string[] =>
    codexAccountHomes.listSessionHomes().concat(accountLaunch?.listCodexSessionHomes() ?? [])
  const { runtime } = createSharedMantaRuntime({
    store: profileStore,
    stats,
    agentSessionClaimSigner: loadAgentSessionClaimSigner(runtimeUserDataPath, runtimeUserDataPath),
    agentHookServer,
    observedPaneIdentities,
    legacyStructuredSessionTabIds: chatJournal.open.legacySessionTabIds,
    accounts: {
      getAdditionalAiVaultCodexHomePaths: getAdditionalCodexHomePaths,
      ...accountLaunch?.runtimeDeps
    },
    pairedEnvironments: pairedEnvironments.runtimeOptions,
    desktopHost: host.desktopTerminal,
    skillTransactionRecovery: host.startSkillTransactionRecovery?.(),
    ptyHost: {
      canRecoverPersistentLocalPtys: () => getDaemonProvider() !== null,
      areFreshLocalPtysPersistent: () => daemonOwnsFreshPersistentPtys(),
      headlessTerminalScrollbackRows: resolveDaemonSessionScrollbackRows()
    },
    applySessionSearchSettings: (before, after) => {
      const next = changedAiVaultSearchSettings(before, after)
      if (next) {
        sessionSearch?.apply(next)
      }
    }
  })
  bindMantadStopTerminalAdmission(runtime.terminalUpdateAdmission)
  profileShutdown.paneGrids = profileShutdown.paintLedger = runtime
  runtime.beginStructuredAgentSessionStartupOpen(chatJournal.maintenanceAfter, chatJournal.open)
  const relay = await attachMantadRuntimeServices({
    runtime,
    store: profileStore,
    userDataPath: runtimeUserDataPath,
    registerCleanup,
    attachAccounts: () => accountLaunch?.attachToRuntime(runtime)
  })
  // Restore prior desktop-pushed account selection before automations or CLI launches.
  const { restoreMantadHostAccountLaunchEnv } =
    await import('../mantad/account-launch/mantad-host-account-launch-env-store')
  restoreMantadHostAccountLaunchEnv(runtime, runtimeUserDataPath)
  featureReadiness.open('accounts')
  sessionSearch = await startMantadHostSearchAndModels(profileStore, runtimeUserDataPath)
  featureReadiness.open('sessionSearch')
  await repairMantadDuplicatePtyPanes(profileStore, runtime)

  // Status changes must republish session.tabs to paired clients.
  const getRuntime = () => runtime
  uninstallHookStatusRepublish = installHookStatusSessionTabsRepublish(agentHookServer, getRuntime)
  registerCleanup(runtime.attachAgentStatusStore(agentHookServer))
  host.installDesktopAgentStatusPublisher?.(runtime, agentHookServer, registerCleanup)

  // Headless registration threads Store into persistence; account homes prefer client then host selection.
  // WSL has no host selection and keeps the desktop-prepared environment.
  await registerHeadlessPtyRuntime(
    runtime,
    async (target, launchEnv, context) =>
      (await codexAccountHomes.selectLaunchHome(target, launchEnv, context)) ??
      (accountLaunch ? accountLaunch.prepareCodexHome(target, launchEnv, context) : null),
    getSettings,
    accountLaunch?.prepareClaudeAuth,
    profileStore,
    accountLaunch?.prepareCodexSessionResume,
    host.desktopTerminal
  )

  // Recover browser/orchestration authority before clients attach to the runtime graph.
  attachSharedRuntimeHostPorts(runtime, {})

  await restoreMantadTerminalAuthority(runtime, timed, featureReadiness, getLocalPtyProvider)

  registerMantadRuntimeShutdownSteps(runtime, profileStore, registerCleanup)
  returnFreePagesAtStop = () => maintainMantadOrchestrationDbAtQuit(runtime)
  // Recovery establishes terminal/dispatch identities before fencing observations; replay startup statuses into the resume recorder too.
  const hooks = bindSharedRuntimeAgentHooks(
    runtime,
    agentHookServer,
    observedPaneIdentities,
    observedStatusCapture
  )
  registerCleanup(hooks)
  await publishMantadRuntimeGraph(runtime, { permanentHeadless: !host.desktopTerminal })

  const connector = await installMantadConnectorHost(runtime, profileStore, registerCleanup)

  const bindHost = resolveMantadBindHost(host.options.bind)
  const rpc = createMantadRuntimeRpcServer(runtime, runtimeUserDataPath, host.options, bindHost)
  pairedEnvironments.bindRpc(rpc)
  runtime.setAgentSenderPeerKey(() => rpc.getE2EEPublicKey())
  // Stop RPC before cleanup can tear down writers and runtime state.
  registerCleanup(() => rpc.stop())
  clearRuntimeMetadataAtStop(runtimeUserDataPath, runtime.getRuntimeId())
  await timed('rpc', () => rpc.start())
  // Nothing below may reach a client until a candidate's supervisor has durably committed it.
  const collectHealth = await commitMantadCandidateWithHealth(
    () =>
      collectMantadHealth(
        getAppEnvironment().getVersion(),
        profileStateAuthority,
        idleExitStartup.previousIdleStop
      ),
    () => ({
      pid: process.pid,
      runtimeId: runtime.getRuntimeId(),
      boundEndpoint: rpc.getWebSocketEndpoint()
    })
  )
  rpc.openCommittedAdmission()
  await agentHookServer.openHeldIngress()
  void scheduleRebootRecovery(runtime, profileStore, agentHookServer, getDaemonProvider())
  worktreeRemovalLifetime.resume(() => runtime.finishInterruptedWorktreeRemovals())
  sweepMantadWorktreeTrash(profileStore, worktreeRemovalLifetime.signal)
  const { automations } = startMantadSchedulers(runtime, profileStore, usageClients, registerCleanup)
  connector.connect()
  relay.start(rpc)
  startMantadDesktopPushService(runtime, rpc)
  console.error(`[mantad] ${describeMantadBindExposure(bindHost)}`)

  const readiness = await buildMantadServeReadiness({
    options: host.options,
    runtimeId: runtime.getRuntimeId(),
    rpc,
    collectHealth
  })

  await new ServeReadinessPublisher().publish(readiness, servePublishMode(host.options))
  // Background chat-journal maintenance, CI-line watches and runtime release reclaim start once this host is serving.
  chatJournal.serving(runtime)
  await startMantadManagedRuntimeReleases(runtime)
  report()
  managedAgentHooks.readinessPublished()

  await idleExitStartup.start({
    rpc,
    agentStates: () => agentHookServer.getStatusSnapshot(),
    hasStagedMigration: () => profileStore.hasStagedMantadMigrationCatalog(),
    automationsBusy: () => mantadSchedulersKeepHostBusy(runtime, profileStore),
    emulatorsBusy: async () =>
      (await runtime.getEmulatorBridge()?.hasLiveManagedSessions()) ?? false,
    registerCleanup
  })
  host.exposeRuntime?.(runtime, profileStore, { stats, automations, getAdditionalCodexHomePaths })
  return { readiness }
}
