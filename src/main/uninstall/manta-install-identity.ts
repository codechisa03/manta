import { access, readdir, readFile } from 'node:fs/promises'
import { basename, dirname, join, posix, win32 } from 'node:path'
import { windowsRegisteredInstallDirectories } from '../windows/windows-registered-install-directories'
import type { MantaUninstallInstallKind } from '../../shared/uninstall/manta-uninstall-types'

export type MantaInstallIdentity = {
  installKind: MantaUninstallInstallKind
  appPath: string | null
  removeAppCommand: string | null
  /** Another Manta build that runs the same ~/.manta hook scripts. */
  otherMantaBuildName: string | null
}

export type MantaInstallIdentityInput = {
  platform: NodeJS.Platform
  isPackaged: boolean
  /** The running Manta executable (Electron's `exe` path). */
  exePath: string
  homeDir: string
  env: NodeJS.ProcessEnv
  linuxPackageType: 'deb' | 'rpm' | null
  exists?: (path: string) => Promise<boolean>
  readText?: (path: string) => Promise<string | null>
  listDir?: (path: string) => Promise<string[]>
}

// Every channel (stable, RC, dev builds) ships this bundle id; see config/electron-builder.config.cjs.
const MANTA_BUNDLE_ID = 'com.stablyai.manta'
// Cask tokens from Casks/manta.rb and Casks/manta@rc.rb.
const MANTA_CASKS = ['manta', 'manta@rc']
const CASKROOMS = ['/opt/homebrew/Caskroom', '/usr/local/Caskroom']
const LINUX_PACKAGE_NAME = 'manta-ide'
const LINUX_PACKAGE_EXECUTABLE = '/opt/Manta/manta-ide'

function pathExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

function readTextOrNull(path: string): Promise<string | null> {
  return readFile(path, 'utf8').catch(() => null)
}

function listDirOrEmpty(path: string): Promise<string[]> {
  return readdir(path).catch(() => [])
}

function macBundleOf(exePath: string): string | null {
  const index = exePath.indexOf('.app/')
  return index === -1 ? null : exePath.slice(0, index + '.app'.length)
}

async function otherMacBuild(
  input: Required<MantaInstallIdentityInput>,
  own: string | null
): Promise<string | null> {
  for (const dir of ['/Applications', join(input.homeDir, 'Applications')]) {
    for (const name of await input.listDir(dir)) {
      const bundle = posix.join(dir, name)
      if (!name.endsWith('.app') || bundle === own) {
        continue
      }
      const plist = await input.readText(posix.join(bundle, 'Contents', 'Info.plist'))
      if (plist?.includes(`<string>${MANTA_BUNDLE_ID}</string>`)) {
        return basename(name, '.app')
      }
    }
  }
  return null
}

function windowsInstallDirs(env: NodeJS.ProcessEnv): string[] {
  return [
    ...windowsRegisteredInstallDirectories(),
    env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, 'Programs', 'Manta') : null,
    env.ProgramFiles ? win32.join(env.ProgramFiles, 'Manta') : null
  ].filter((dir): dir is string => dir !== null)
}

// Mirrors config/nsis/manta-other-install-check.nsh: the other registration is the other install dir.
async function otherWindowsBuild(
  input: Required<MantaInstallIdentityInput>,
  own: string | null
): Promise<string | null> {
  for (const dir of windowsInstallDirs(input.env)) {
    if (
      dir.toLowerCase() !== own?.toLowerCase() &&
      (await input.exists(win32.join(dir, 'Manta.exe')))
    ) {
      return `Manta in ${dir}`
    }
  }
  return null
}

async function homebrewCask(input: Required<MantaInstallIdentityInput>): Promise<string | null> {
  for (const cask of MANTA_CASKS) {
    for (const root of CASKROOMS) {
      if (await input.exists(posix.join(root, cask))) {
        return cask
      }
    }
  }
  return null
}

async function hasLinuxPackage(input: Required<MantaInstallIdentityInput>): Promise<string | null> {
  return (await input.exists(LINUX_PACKAGE_EXECUTABLE)) ? 'Manta (system package)' : null
}

export async function resolveMantaInstallIdentity(
  raw: MantaInstallIdentityInput
): Promise<MantaInstallIdentity> {
  const input: Required<MantaInstallIdentityInput> = {
    exists: pathExists,
    readText: readTextOrNull,
    listDir: listDirOrEmpty,
    ...raw
  }
  const none = { removeAppCommand: null, otherMantaBuildName: null }
  if (input.platform === 'darwin') {
    const appPath = input.isPackaged ? macBundleOf(input.exePath) : null
    const otherMantaBuildName = await otherMacBuild(input, appPath)
    if (!appPath) {
      return { ...none, installKind: 'unknown', appPath: null, otherMantaBuildName }
    }
    // A cask installs into /Applications; a copy elsewhere is the user's own.
    const cask = dirname(appPath) === '/Applications' ? await homebrewCask(input) : null
    return cask
      ? {
          installKind: 'mac-homebrew',
          appPath,
          removeAppCommand: `brew uninstall --cask ${cask}`,
          otherMantaBuildName
        }
      : { ...none, installKind: 'mac-app', appPath, otherMantaBuildName }
  }
  if (input.platform === 'win32') {
    const appPath = input.isPackaged ? win32.dirname(input.exePath) : null
    return {
      ...none,
      installKind: appPath ? 'windows-installer' : 'unknown',
      appPath,
      otherMantaBuildName: await otherWindowsBuild(input, appPath)
    }
  }
  if (input.platform === 'linux') {
    const appImage = input.isPackaged ? input.env.APPIMAGE?.trim() || null : null
    if (appImage) {
      return {
        ...none,
        installKind: 'linux-appimage',
        appPath: appImage,
        otherMantaBuildName: await hasLinuxPackage(input)
      }
    }
    if (input.isPackaged && input.linuxPackageType) {
      const manager = input.linuxPackageType === 'deb' ? 'apt' : 'dnf'
      return {
        installKind: 'linux-package',
        appPath: dirname(input.exePath),
        removeAppCommand: `sudo ${manager} remove ${LINUX_PACKAGE_NAME}`,
        otherMantaBuildName: null
      }
    }
    return {
      ...none,
      installKind: 'unknown',
      appPath: null,
      otherMantaBuildName: input.isPackaged ? null : await hasLinuxPackage(input)
    }
  }
  return { ...none, installKind: 'unknown', appPath: null }
}

/** NSIS writes `Uninstall <product>.exe` beside the app. */
export async function findWindowsUninstaller(
  installDir: string,
  listDir: (path: string) => Promise<string[]> = listDirOrEmpty
): Promise<string | null> {
  const file = (await listDir(installDir)).find((name) => /^Uninstall .+\.exe$/i.test(name))
  return file ? win32.join(installDir, file) : null
}
