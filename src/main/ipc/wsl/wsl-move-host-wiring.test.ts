import { expect, it, vi } from 'vitest'
import { listRemoteMantadFolderCatalog } from '../../managed-server/migration/linking/mantad-server-folder-workspaces'
import { listRemoteMantadRepositories } from '../../managed-server/migration/linking/mantad-server-repositories'
import { mantadMigrationDestinationFor } from '../../managed-server/lifecycle/mantad-runtime-conversion-wiring'
import { connectWslMoveHost } from './wsl-move-host-wiring'

const saved = {
  id: 'wsl:Ubuntu',
  name: 'Ubuntu',
  runtimeId: 'stopped-server',
  mantadDeployment: {}
}

vi.mock('../../wsl/host-lifecycle/wsl-host-service-instance', () => ({
  getWslHostService: () => ({
    recordForEnvironment: async () => ({}),
    getStatuses: () => [],
    connect: async () => {}
  })
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async () => saved
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store', () => ({
  findWslHostDeployment: async () => null
}))
vi.mock('../../../shared/remote-runtime/host-catalog/runtime-environments', async (original) => ({
  ...(await original<object>()),
  getPreferredPairingOffer: () => ({})
}))
vi.mock('../../../shared/remote-runtime/pairing/pairing', () => ({
  encodePairingOffer: () => 'code'
}))
vi.mock('../runtime-environments/status/runtime-environment-status-probe', () => ({
  getRuntimeEnvironmentStatus: async () => ({
    ok: true,
    result: { runtimeId: 'started-server', capabilities: [] }
  })
}))
vi.mock('../../browser/hub/browser-hub-loader', () => ({
  loadBrowserHub: async () => ({ activeBrowserRoutePartitionMantaProfileId: () => null })
}))
vi.mock('../../managed-server/lifecycle/mantad-runtime-conversion-wiring', () => ({
  mantadMigrationDestinationFor: vi.fn()
}))
vi.mock('../../managed-server/migration/linking/mantad-server-repositories', () => ({
  listRemoteMantadRepositories: vi.fn(async () => [])
}))
vi.mock('../../managed-server/migration/linking/mantad-server-folder-workspaces', () => ({
  listRemoteMantadFolderCatalog: vi.fn(async () => ({ folderWorkspaces: [] }))
}))

it('expects the server that answered, not the one the host ran before this connect', async () => {
  const host = await connectWslMoveHost('/data', 'Ubuntu', 'user')
  await host?.readHolding()

  const answered = { expectedRuntimeId: 'started-server' }
  expect(listRemoteMantadRepositories).toHaveBeenCalledWith('code', answered)
  expect(listRemoteMantadFolderCatalog).toHaveBeenCalledWith('code', answered)
  expect(mantadMigrationDestinationFor).toHaveBeenCalledWith(
    expect.objectContaining({ runtimeId: 'started-server' })
  )
})
