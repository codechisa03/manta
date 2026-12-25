// @manta-isolated-worker -- vi.mock stands in for the guest and every deploy step.
// A connect whose server lacks the distro's registry id restarts it, also right after installing it.
import { beforeEach, expect, it, vi } from 'vitest'
import type { MantadHostTransport } from '../../managed-server/install/mantad-host-transport'
import { UNVERIFIABLE_MANTAD_TERMINAL_CENSUS } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-terminal-census'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import { deployAndLaunchWslMantad } from './wsl-mantad-deploy'
import type { readWslMantadIncumbent } from './wsl-mantad-incumbent'

const VERSION = '0.1.0+aa01'
const DISTRO_ID = '11111111-2222-3333-4444-555555555555'

const guest = vi.hoisted((): { active: string | null; serverId: string | null; stops: number } => ({
  active: null,
  serverId: null,
  stops: 0
}))

vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.0.0', getPath: () => '/tmp/manta-user-data' })
}))
vi.mock('./wsl-mantad-held-context', () => ({
  holdWslDistroWithContext: async () => ({
    context: {
      activationRecord: { active: guest.active },
      serverTarget: {},
      host: { os: 'linux' },
      remoteHome: '/home/u'
    },
    connectState: null,
    launchIdentity: { holder: 'adopted', linuxUser: null, defaultLinuxUser: null }
  })
}))
vi.mock('../../managed-server/lifecycle/mantad-managed-runtime-context', async (original) => ({
  ...(await original<object>()),
  managedMantadSlot: () => ({}),
  managedMantadInstallDir: () => '/home/u/.manta-remote/mantad'
}))
vi.mock('./wsl-mantad-connect-state-snapshot', () => ({
  wslMantadConnectStateHints: () => ({
    instanceLock: () => undefined,
    deployPreRead: () => undefined
  })
}))
vi.mock('../../managed-server/activation/mantad-activation-recovery', () => ({
  recoverInterruptedMantadActivation: async () => ({ outcome: 'none' })
}))
vi.mock('../../managed-server/activation/mantad-activation-record-store', async (original) => ({
  ...(await original<object>()),
  readMantadActivationRecord: async () => ({ active: guest.active })
}))
vi.mock('./wsl-mantad-instance-adoption', () => ({
  adoptUnrecordedWslMantad: async () => ({ outcome: 'none' })
}))
vi.mock('./wsl-mantad-install-refusal', () => ({ refuseUninstalled: async () => {} }))
vi.mock('../../mantad/artifact-slots/mantad-artifact-materializer', () => ({
  materializeMantadArtifact: async () => '/tmp/mantad'
}))
vi.mock('../../managed-server/install/mantad-local-build-hash', async (original) => ({
  ...(await original<object>()),
  computeLocalMantadBuildHash: () => 'aa01'
}))
vi.mock('../../managed-server/install/remote-versioned-install', async (original) => ({
  ...(await original<object>()),
  readLocalFullVersion: () => '0.1.0+aa01'
}))
vi.mock('../../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves', () => ({
  isWslMoveUnderwayOnHost: () => false
}))
vi.mock('./wsl-mantad-update-admission', async (original) => ({
  ...(await original<object>()),
  admitWslMantadLaunch: async ({ record }: { record: object }) => record
}))
vi.mock('./wsl-mantad-one-fence-deploy', () => ({
  deployWslMantadWithOneFence: async () => {
    const outcome = guest.active ? 'already-active' : 'activated'
    guest.active = '0.1.0+aa01'
    return { deployed: { outcome, fullVersion: '0.1.0+aa01' }, woken: true }
  }
}))
vi.mock('./wsl-mantad-version-gc-memo', () => ({ pruneWslMantadVersionsUntilClean: async () => {} }))
vi.mock('../../managed-server/activation/mantad-active-readiness', async (original) => ({
  ...(await original<object>()),
  assertActiveMantadLive: () => {},
  activeMantadReadinessFromOutput: () => ({ boundEndpoint: null })
}))
// The guest's answer to the serving probe: alive, ready, its pid, and how it was started.
vi.mock('../../managed-server/install/mantad-remote-runtime-control', async (original) => ({
  ...(await original<object>()),
  execMantadRemote: async () => {
    const end = '\n__MANTA_WSL_ACTIVE_PROBE_END__\n'
    const id = guest.serverId ? `MANTA_WSL_DISTRO_GUID=${guest.serverId}\n` : ''
    return `LIVE${end}{}${end}77\n__MANTA_WSL_HOST_LAUNCH__\n${id}`
  }
}))
vi.mock('../../managed-server/lifecycle/mantad-idle-restart-stop', () => ({
  stopIdleMantadForRestart: async () => {
    guest.stops += 1
    return { state: 'retired', version: '0.1.0+aa01' }
  }
}))
vi.mock('../../managed-server/lifecycle/mantad-managed-wake', async (original) => ({
  ...(await original<object>()),
  wakeStoppedManagedMantad: async () => {
    guest.serverId = '11111111-2222-3333-4444-555555555555'
    return { outcome: 'started' }
  }
}))

// As the real count: a record that names no active server cannot be counted.
const readIncumbent: typeof readWslMantadIncumbent = async ({ context }) => ({
  census: {
    ...UNVERIFIABLE_MANTAD_TERMINAL_CENSUS,
    ...(context.activationRecord.active === VERSION
      ? { liveSessions: 0, inProcessSessions: 0, chatSessions: 0, answered: true }
      : {})
  },
  readiness: null,
  recount: async () => UNVERIFIABLE_MANTAD_TERMINAL_CENSUS,
  releaseAdmission: async () => {}
})

function connect(distro: string, ...registryReads: (string | null)[]) {
  const transport = {
    getTarget: () => ({ kind: 'wsl', id: `wsl:${distro}`, distro, label: distro })
  }
  return deployAndLaunchWslMantad(distro, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an adopted holder is never released.
    holder: {} as WslDistroHolder,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked steps only name the target.
    createTransport: () => transport as unknown as MantadHostTransport,
    readRegistryId: async () => registryReads.shift() ?? null,
    readIncumbent
  })
}

beforeEach(() => {
  Object.assign(guest, { active: null, serverId: null, stops: 0 })
})

it('restarts the server it just installed when that one started without the id', async () => {
  const launch = await connect('Fresh', null, DISTRO_ID)
  expect(launch).toMatchObject({ outcome: 'ready', distroId: DISTRO_ID })
  expect(launch).not.toHaveProperty('deferredUpdate')
  expect(guest).toMatchObject({ stops: 1, serverId: DISTRO_ID })
})

it('leaves a server alone that was started with the id', async () => {
  Object.assign(guest, { active: VERSION, serverId: DISTRO_ID })
  expect(await connect('Healthy', DISTRO_ID)).toMatchObject({ outcome: 'ready' })
  expect(guest.stops).toBe(0)
})
