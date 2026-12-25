import { getMantadSshDeployment } from '../../shared/remote-runtime/host-catalog/runtime-environments'
import { listEnvironments } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import type { MantaUninstallHostEntry } from '../../shared/uninstall/manta-uninstall-types'
import { callRuntimeEnvironment } from '../ipc/runtime-environments/requests/runtime-environment-transport-routing'
import { getRuntimeEnvironmentStatus } from '../ipc/runtime-environments/status/runtime-environment-status-probe'
import { translateMain } from '../i18n/main-i18n'

const STATUS_PROBE_TIMEOUT_MS = 4_000
// The host removes every agent's hooks before it answers.
const REMOVE_TIMEOUT_MS = 60_000

/** SSH hosts running a server Manta deployed; that server installs agent hooks on the host. */
export async function listMantaUninstallSshHosts(
  userDataPath: string
): Promise<MantaUninstallHostEntry[]> {
  const environments = (await listEnvironments(userDataPath)).filter((environment) =>
    getMantadSshDeployment(environment)
  )
  return Promise.all(
    environments.map(async (environment) => {
      const connected = await getRuntimeEnvironmentStatus(
        userDataPath,
        environment.id,
        STATUS_PROBE_TIMEOUT_MS,
        { observeOnly: true }
      )
        .then((response) => response.ok)
        .catch(() => false)
      return {
        hostId: environment.id,
        label: environment.name,
        connected,
        state: connected ? 'present' : 'needs-user',
        detail: connected
          ? null
          : translateMain('settings.uninstall.host.notConnected', 'Not connected.')
      } satisfies MantaUninstallHostEntry
    })
  )
}

/** Turning the host's setting off makes its server remove its managed hooks and stay off. */
export async function removeMantaUninstallSshHostHooks(
  userDataPath: string,
  hostId: string
): Promise<void> {
  const response = await callRuntimeEnvironment(
    userDataPath,
    hostId,
    'settings.update',
    { agentStatusHooksEnabled: false },
    REMOVE_TIMEOUT_MS
  )
  if (response.ok !== true) {
    throw new Error(response.error.message)
  }
}
