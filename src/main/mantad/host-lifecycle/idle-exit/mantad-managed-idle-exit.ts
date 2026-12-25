// Live terminals block idle exit; ordinary shutdown disconnects without killing their daemon.
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { RELAY_INSTALL_LOCK_NAME } from '../../../../shared/remote-runtime/relay/relay-install-lock-name'
import type { RuntimeRpcClientActivity } from '../../../runtime/rpc/server/runtime-rpc'
import { MANTAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../../shared/remote-runtime/serve-supervisor/mantad-managed-launch-env'
import {
  MANTAD_IDLE_EXIT_TIMEOUT_MS,
  readMantadE2EIdleTimeoutMs,
  readMantadIdleTimeoutMs
} from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-idle-exit'
import {
  MantadIdleExitMonitor,
  type MantadIdleExitEvidence,
  type MantadIdleProbe,
  type MantadIdleVerdict
} from './mantad-idle-exit-monitor'
import { isFileMissing } from '../../../../shared/errors/errno-code'

export type MantadManagedIdleExitConfig = { timeoutMs: number; activationRoot: string }

/** User-started/paired servers never idle out; only client-managed launches opt in. */
export function resolveMantadManagedIdleExit(
  env: NodeJS.ProcessEnv
): MantadManagedIdleExitConfig | null {
  const activationRoot = env[MANTAD_MANAGED_ACTIVATION_ROOT_ENV]
  if (!activationRoot) {
    return null
  }
  return {
    timeoutMs:
      readMantadE2EIdleTimeoutMs(env) ?? readMantadIdleTimeoutMs(env) ?? MANTAD_IDLE_EXIT_TIMEOUT_MS,
    activationRoot
  }
}

export type MantadManagedIdleExitPorts = {
  readClientActivity: () => RuntimeRpcClientActivity
  listTerminals: () => Promise<readonly unknown[]>
  /** Null means some daemon generation did not answer. */
  countDaemonSessions: () => Promise<number | null>
  hasDaemon: () => boolean
  agentStates: () => readonly { state: string }[]
  hasChatProviders: () => boolean
  hasStagedMigration: () => boolean
  /** Enabled schedules or unsettled runs would be lost on exit. */
  automationsBusy: () => boolean
  /** Exit would shut down the emulators Manta started for a workspace. */
  emulatorsBusy: () => Promise<boolean>
  activationFenceExists: (root: string) => Promise<boolean>
}

export function createMantadIdleProbes(
  config: MantadManagedIdleExitConfig,
  ports: MantadManagedIdleExitPorts
): MantadIdleProbe[] {
  const verdict = (busy: boolean): MantadIdleVerdict => (busy ? 'busy' : 'idle')
  return [
    {
      name: 'clients',
      read: () => {
        const activity = ports.readClientActivity()
        return verdict(activity.openConnections > 0 || activity.requestsInFlight > 0)
      }
    },
    {
      name: 'terminals',
      read: async () => {
        if ((await ports.listTerminals()).length > 0) {
          return 'busy'
        }
        // Daemons may retain sessions absent from this process’s provider inventory.
        if (!ports.hasDaemon()) {
          return 'idle'
        }
        const live = await ports.countDaemonSessions()
        return live === null ? 'unverifiable' : verdict(live > 0)
      }
    },
    {
      name: 'agents',
      read: () => verdict(ports.agentStates().some((entry) => entry.state === 'working'))
    },
    { name: 'chat-providers', read: () => verdict(ports.hasChatProviders()) },
    { name: 'migration', read: () => verdict(ports.hasStagedMigration()) },
    { name: 'automations', read: () => verdict(ports.automationsBusy()) },
    { name: 'emulators', read: async () => verdict(await ports.emulatorsBusy()) },
    {
      name: 'activation',
      read: async () => verdict(await ports.activationFenceExists(config.activationRoot))
    }
  ]
}

/** A bare activation root may be interrupted acquisition; only its lock proves a held fence. */
export async function activationFenceExists(root: string): Promise<boolean> {
  try {
    await stat(join(root, RELAY_INSTALL_LOCK_NAME))
    return true
  } catch (error) {
    if (isFileMissing(error)) {
      return false
    }
    throw error
  }
}

export function installMantadManagedIdleExit(input: {
  config: MantadManagedIdleExitConfig
  ports: MantadManagedIdleExitPorts
  stop: (evidence: MantadIdleExitEvidence) => void | boolean | Promise<void | boolean>
}): () => void {
  const monitor = new MantadIdleExitMonitor({
    timeoutMs: input.config.timeoutMs,
    probes: createMantadIdleProbes(input.config, input.ports),
    lastClientActivityAt: () => input.ports.readClientActivity().lastRequestAt,
    onIdle: input.stop
  })
  monitor.start()
  return () => monitor.stop()
}
