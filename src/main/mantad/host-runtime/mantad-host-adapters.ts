import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { MANTAD_CLI_PACKAGE_FILENAME } from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import {
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import { createNodeServiceEnvironment } from '../../backend/node-service-environment'
import { setSecretStore } from '../../../shared/secure-storage/secret-store'
import { resolveMantadInstallRoot, resolveMantadPath } from './mantad-app-paths'
import { getMantadCliLauncherPath } from '../serve-startup/mantad-cli-launcher'
import { createMantadSecretStore, type MantadSecretStore } from '../credentials/mantad-secret-store'
import { setSpeechServiceFactories } from '../../speech/speech-runtime-service'
import { mantadSpeechServiceFactories } from './mantad-speech-services'
import { enableOsTrustForMantaRequests } from '../../network/node-system-ca'

let quitRegisteredHandlers = (): void => {}

export function runMantadQuitHandlers(): void {
  quitRegisteredHandlers()
}

function createNodeAppEnvironment(): AppEnvironment {
  const host = createNodeServiceEnvironment({
    getPath: resolveMantadPath,
    getAppPath: () => resolveMantadInstallRoot(),
    getVersion: () => process.env.MANTA_VERSION ?? '0.0.0-mantad',
    isPackaged: () => true,
    getCliLauncherPath: getMantadCliLauncherPath
  })
  quitRegisteredHandlers = host.runQuitHandlers
  return host.environment
}

let mantadSecretStore: MantadSecretStore | null = null

export async function prepareMantadSecretStore(
  keyDir: string,
  userDataPath: string
): Promise<boolean> {
  if (!mantadSecretStore) {
    throw new Error('mantad_secret_store_not_installed — call installMantadHostAdapters() first')
  }
  return mantadSecretStore.prepare({ keyDir, userDataPath })
}

/** Stamp the bundle’s own release so inherited desktop versions cannot misidentify this server. */
export function stampMantadAppVersion(installRoot: () => string = resolveMantadInstallRoot): void {
  let version: unknown
  try {
    const path = join(installRoot(), ...MANTAD_CLI_PACKAGE_FILENAME.split('/'))
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    version = parsed && typeof parsed === 'object' && 'version' in parsed ? parsed.version : null
  } catch {
    return
  }
  if (typeof version === 'string' && version.length > 0) {
    process.env.MANTA_APP_VERSION = version
  }
}

export function installMantadHostAdapters(): void {
  enableOsTrustForMantaRequests()
  stampMantadAppVersion()
  setAppEnvironment(createNodeAppEnvironment())
  mantadSecretStore = createMantadSecretStore()
  setSecretStore(mantadSecretStore)
  setSpeechServiceFactories(mantadSpeechServiceFactories)
}
