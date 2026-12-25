import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isValidAppVersion } from '../../../../shared/app-lifecycle/identity/app-version'
import { MANTAD_TEMPLATE_MANIFEST_FILENAME } from '../../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import {
  MANTAD_ACTIVATION_FILENAME,
  MANTAD_ACTIVATION_TRANSACTION_DIRNAME
} from '../../../../main/managed-server/mantad-serve-update-runtime'
import { SERVE_RUNTIME_ENV } from '../../../../shared/remote-runtime/serve-supervisor/mantad-local-serve-selection'
import {
  MANTAD_REMOTE_DIRNAME,
  parseMantadServerTarballManifest,
  type MantadServerTarballManifest
} from '../../../../shared/remote-runtime/serve-supervisor/mantad-supervised-update-handoff'
import { resolveForegroundMantaExecutable } from '../../manta-app-executable'
import { resolveLocalServeRuntime } from '../startup/serve-mantad-launch'
import { errorMessage } from '../../../../shared/errors/error-message'
import { PACKAGED_APP_ROOT_NAME } from '../supervision/serve-supervisor-relocation'
import type { SupervisedMantadBootBlocked } from './serve-mantad-slot-resolution'
import { isFileMissing } from '../../../../shared/errors/errno-code'

/** The build a supervised server falls back to: a server tarball, or the Linux desktop package that started it. */
export type SupervisedMantadBase = {
  kind: 'tarball' | 'package'
  appVersion: string
  runtime: MantadServerTarballManifest['runtime']
  /** The base's own mantad; a package unpacks it first, so this runs only when the base must be named or proven. */
  build: () => Promise<{ mantadVersion: string; dir: string }>
}

export async function readSupervisedMantadBase(
  appRoot: string,
  userDataPath: string
): Promise<SupervisedMantadBase | null> {
  // A compiled server's CLI names its own `mantad` folder as the app root.
  const root = basename(appRoot) === 'mantad' ? dirname(appRoot) : appRoot
  try {
    await stat(join(root, 'bin', 'manta-ide'))
    const manifest = parseMantadServerTarballManifest(await readFile(join(root, 'VERSION'), 'utf8'))
    if (manifest) {
      const build = { mantadVersion: manifest.mantadVersion, dir: join(root, 'mantad') }
      const { appVersion, runtime } = manifest
      return { kind: 'tarball', appVersion, runtime, build: async () => build }
    }
  } catch {
    // Not a server tarball; it may be the desktop package.
  }
  return basename(appRoot) === PACKAGED_APP_ROOT_NAME
    ? readPackageBase(appRoot, userDataPath)
    : null
}

/** Boot selection's read: a package it cannot read blocks and retries, never boots over the record. */
export function readBootBase(
  appRoot: string,
  userDataPath: string
): Promise<SupervisedMantadBase | SupervisedMantadBootBlocked | null> {
  return readSupervisedMantadBase(appRoot, userDataPath).catch((error: unknown) => ({
    kind: 'blocked',
    code: 'mantad_boot_base_unreadable',
    slot: null,
    retry: true,
    diagnostic: `The installed Manta package could not be read, so nothing was started: ${errorMessage(error)}`
  }))
}

/** Throws while the package cannot be read (an install in progress), so a committed slot is never skipped for it. */
async function readPackageBase(
  appRoot: string,
  userDataPath: string
): Promise<SupervisedMantadBase | null> {
  const pkg: unknown = JSON.parse(await readFile(join(appRoot, 'out', 'package.json'), 'utf8'))
  const appVersion = pkg && typeof pkg === 'object' && 'version' in pkg ? pkg.version : null
  if (typeof appVersion !== 'string' || !isValidAppVersion(appVersion)) {
    throw new Error(`the installed Manta package names no valid version (${String(appVersion)}).`)
  }
  const manifest = await readFile(
    join(dirname(appRoot), 'mantad-template', MANTAD_TEMPLATE_MANIFEST_FILENAME),
    'utf8'
  ).catch(async (error: unknown) => {
    // Local builds may ship no server, so Electron serves them, unless this profile already took an update.
    if (isFileMissing(error) && !(await hasActivationState(userDataPath))) {
      return null
    }
    throw error
  })
  if (manifest === null) {
    return null
  }
  const template: unknown = JSON.parse(manifest)
  const named = template && typeof template === 'object' && 'runtime' in template
  return {
    kind: 'package',
    appVersion,
    runtime: named && template.runtime === 'standalone-bun' ? 'standalone-bun' : 'node',
    build: async () => {
      // The package's own server, whatever this profile would choose, so recovery never depends on live state.
      const selection = await resolveLocalServeRuntime({
        executable: resolveForegroundMantaExecutable(),
        appRoot,
        userDataPath,
        usesMacUpdateHandoff: false,
        env: { ...process.env, [SERVE_RUNTIME_ENV]: 'mantad' }
      })
      if (selection.kind !== 'mantad') {
        throw new Error(`the package's server could not be prepared: ${selection.reason}`)
      }
      return { mantadVersion: selection.version, dir: dirname(selection.entry || selection.runtime) }
    }
  }
}

/** Unsure is never absent: only a confirmed-missing marker lets the package fall back to Electron. */
async function hasActivationState(userDataPath: string): Promise<boolean> {
  const remote = join(userDataPath, MANTAD_REMOTE_DIRNAME)
  const markers = [MANTAD_ACTIVATION_FILENAME, MANTAD_ACTIVATION_TRANSACTION_DIRNAME]
  const found = await Promise.all(
    markers.map((name) =>
      stat(join(remote, name)).then(
        () => true,
        (error: unknown) => {
          if (isFileMissing(error)) {
            return false
          }
          throw error
        }
      )
    )
  )
  return found.some(Boolean)
}
