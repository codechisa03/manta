import { startMantad } from '../host-runtime/mantad-entry'
import process from 'node:process'
import { MANTAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/mantad-managed-launch-env'
import { MANTA_SERVE_SUPERVISED_ENV } from '../../../shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'
import { errorMessage } from '../../../shared/errors/error-message'
import { resolveMantadInstallRoot, resolveUserDataPath } from '../host-runtime/mantad-app-paths'
import { configureMantadRemoteUpdaterForLaunch } from '../updates/mantad-remote-updater-eligibility'
import { MANTAD_USAGE, parseArgs } from './mantad-command-arguments'
import {
  installMantadShutdownSignals,
  type MantadShutdownTrigger
} from '../host-lifecycle/mantad-lifecycle'
import { installMantadProcessErrorGuards } from '../host-lifecycle/mantad-process-error-guards'
import { installMantadStopRequestListeners } from '../host-lifecycle/managed-stop/mantad-stop-request-listener'
import { prepareMantadManagedStop } from '../host-lifecycle/managed-stop/mantad-managed-stop-admission'
import { MANTAD_MANAGED_STOP_PREPARE_DEADLINE_MS } from '../host-lifecycle/managed-stop/mantad-stop-deadlines'
import { stopMantadAfterStartup } from '../host-lifecycle/mantad-stop-after-startup'
import { takeMantadSupervisorChannel } from '../host-lifecycle/mantad-supervisor-channel'
import { bindMantadIdleShutdown } from '../host-lifecycle/idle-exit/mantad-managed-idle-exit-host'

export type MantadLaunch = {
  /** A supervisor that performs cutovers holds this server's IPC channel. */
  supervisorOwned: boolean
  installRoot: string
  getShutdownTrigger: () => MantadShutdownTrigger | null
}

const defaultBeforeStart = (launch: MantadLaunch): Promise<unknown> =>
  configureMantadRemoteUpdaterForLaunch(
    {
      platform: process.platform,
      arch: process.arch,
      supervisorOwned: launch.supervisorOwned,
      supervised: process.env[MANTA_SERVE_SUPERVISED_ENV] === '1',
      managed: Boolean(process.env[MANTAD_MANAGED_ACTIVATION_ROOT_ENV])
    },
    {
      userDataPath: resolveUserDataPath(),
      installRoot: launch.installRoot,
      getShutdownTrigger: launch.getShutdownTrigger
    }
  )

let beforeStart: ((launch: MantadLaunch) => Promise<unknown>) | null = defaultBeforeStart

/** Runs once before the runtime starts, so RPC never serves without it. */
export function setMantadBeforeStartHook(hook: typeof beforeStart): void {
  beforeStart = hook
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const options = parseArgs(argv)
  if (options.help) {
    console.log(MANTAD_USAGE)
    return
  }
  // A supervised child must be stoppable by its supervisor before it can take the profile.
  const supervisor = takeMantadSupervisorChannel()
  if (supervisor.owned && !process.connected) {
    console.error('mantad: the supervisor is already gone; not starting')
    process.exit(1)
  }
  await supervisor.armed().catch((error: unknown) => {
    console.error(`mantad: ${errorMessage(error)}`)
    process.exit(1)
  })
  const installRoot = resolveMantadInstallRoot()
  let shutdownTrigger: MantadShutdownTrigger | null = null
  await beforeStart?.({
    supervisorOwned: supervisor.owned,
    installRoot,
    getShutdownTrigger: () => shutdownTrigger
  }).catch((error: unknown) => {
    console.warn('[mantad] A launch hook failed; starting without it', error)
  })
  // Fire-and-forget startup work can reject before its first await completes.
  installMantadProcessErrorGuards(() => shutdownTrigger)
  const startup = startMantad(options)
  const requestShutdown = installMantadShutdownSignals(() => stopMantadAfterStartup(startup))
  shutdownTrigger = requestShutdown
  const handle = await startup
  // Stop requests must name the runtime/instance established by startup.
  installMantadStopRequestListeners(
    (managedStop) =>
      requestShutdown(
        'stop request',
        undefined,
        0,
        managedStop
          ? {
              run: (signal) =>
                prepareMantadManagedStop(managedStop, undefined, undefined, undefined, signal),
              deadlineMs: MANTAD_MANAGED_STOP_PREPARE_DEADLINE_MS
            }
          : undefined
      ),
    {
      installRoot,
      managedStop: handle.managedStop
    }
  )
  bindMantadIdleShutdown(requestShutdown)
}
