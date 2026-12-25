import process from 'node:process'
import { startBackendCore } from '../../backend/core-runtime'
import { resolveUserDataPath } from './mantad-app-paths'
import { prepareMantadCliLauncher } from '../serve-startup/mantad-cli-launcher'
import { startMantadChildProcessHelper } from './mantad-child-process-helper'
import { installMantadHostAdapters, runMantadQuitHandlers } from './mantad-host-adapters'
import { prepareMantadSecretStoreAndMigrate } from '../credentials/mantad-secret-store-startup'
import type { MantadHandle, MantadOptions } from '../serve-startup/mantad-start-contract'
import { stampRuntimeSourceEnv } from '../../../shared/remote-runtime/host-catalog/runtime-source-env'
import { MANTA_SERVE_SUPERVISED_ENV } from '../../../shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'
import { trackManagedProviderRelayOwnership } from '../../provider-relay/provider-relay-ownership'

/** Resolve after transport readiness publishes the desktop-compatible serve payload. */
export async function startMantad(options: MantadOptions = {}): Promise<MantadHandle> {
  installMantadHostAdapters()
  trackManagedProviderRelayOwnership()
  // Worker-row writers read the boot id synchronously; prime it before any worker starts.
  void import('../../system/system-boot').then(({ readSystemBootId }) => readSystemBootId())
  // Inherited terminal identity must not fence mantad’s CLI children to the launching desktop.
  stampRuntimeSourceEnv(process.env, null)
  const userDataPath = resolveUserDataPath()
  // Override inherited data roots so CLI-shared Codex homes resolve on this host.
  process.env.MANTA_USER_DATA_PATH = userDataPath
  startMantadChildProcessHelper()
  return startBackendCore({
    userDataPath,
    supervised: process.env[MANTA_SERVE_SUPERVISED_ENV] === '1',
    options,
    prepareCliLauncher: prepareMantadCliLauncher,
    prepareSecrets: prepareMantadSecretStoreAndMigrate,
    runQuitHandlers: runMantadQuitHandlers
  })
}
