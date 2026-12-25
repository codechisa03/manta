import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  MANTAD_MOBILE_WEB_MANIFEST,
  MANTAD_SERVER_TARGET_FILENAME,
  MANTAD_VERSION,
  mantadArtifactFilenames,
  mantadMobileWebAssetFilenames
} from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import { mantadStandaloneArtifactFilenames } from '../../../shared/remote-runtime/mantad-distribution/mantad-standalone-artifacts'
import {
  COMPAT_SERVER_TARGETS,
  SERVER_TARGETS
} from '../../../shared/node-runtime/node-runtime-pin'
import { mantadAgentBrowserNativeName } from '../../../shared/remote-runtime/mantad-distribution/mantad-agent-browser-name'

/** Hash installed bytes in the build's order; a version marker is not proof of delivery. */
export async function readMantadArtifactIdentity(directory: string): Promise<string> {
  const hash = createHash('sha256')
  for (const filename of await listMantadArtifactFilenames(directory)) {
    for await (const chunk of createReadStream(join(directory, filename))) {
      hash.update(chunk)
    }
  }
  return `${MANTAD_VERSION}+${hash.digest('hex').slice(0, 12)}`
}

/** The installed files the artifact identity covers, in the build's order. */
export async function listMantadArtifactFilenames(directory: string): Promise<string[]> {
  const pathExists = (filename: string): Promise<boolean> =>
    access(join(directory, filename)).then(
      () => true,
      () => false
    )
  const standaloneBin = (await pathExists('mantad.exe'))
    ? 'mantad.exe'
    : (await pathExists('mantad'))
      ? 'mantad'
      : null
  if (standaloneBin) {
    if (await pathExists(MANTAD_SERVER_TARGET_FILENAME)) {
      const target = z
        .enum([...SERVER_TARGETS, ...COMPAT_SERVER_TARGETS])
        .parse((await readFile(join(directory, MANTAD_SERVER_TARGET_FILENAME), 'utf8')).trim())
      const platform = target.startsWith('win32-')
        ? 'win32'
        : target.startsWith('darwin-')
          ? 'darwin'
          : 'linux'
      const browser = mantadAgentBrowserNativeName(
        platform,
        target.split('-')[1] ?? '',
        target.endsWith('-musl') ? 'musl' : 'glibc'
      )
      const mobileWebAssets = (await pathExists(MANTAD_MOBILE_WEB_MANIFEST))
        ? mantadMobileWebAssetFilenames(
            await readFile(join(directory, MANTAD_MOBILE_WEB_MANIFEST), 'utf8')
          )
        : null
      const filenames = mantadStandaloneArtifactFilenames(target, mobileWebAssets)
      if (await pathExists(browser)) {
        filenames.push(browser)
      }
      return filenames
    }
    const exeSuffix = standaloneBin.endsWith('.exe') ? '.exe' : ''
    const candidates = [
      standaloneBin,
      `bin/manta-terminal-host${exeSuffix}`,
      `bin/manta-sidecar${exeSuffix}`
    ]
    const present = await Promise.all(candidates.map(pathExists))
    return candidates.filter((_, index) => present[index])
  }
  const target = z
    .enum([...SERVER_TARGETS, ...COMPAT_SERVER_TARGETS])
    .parse((await readFile(join(directory, MANTAD_SERVER_TARGET_FILENAME), 'utf8')).trim())
  const platform = target.startsWith('win32-')
    ? 'win32'
    : target.startsWith('darwin-')
      ? 'darwin'
      : 'linux'
  const browser = mantadAgentBrowserNativeName(
    platform,
    target.split('-')[1] ?? '',
    target.endsWith('-musl') ? 'musl' : 'glibc'
  )
  const filenames = mantadArtifactFilenames(
    target,
    mantadMobileWebAssetFilenames(await readFile(join(directory, MANTAD_MOBILE_WEB_MANIFEST), 'utf8'))
  )
  if (existsSync(join(directory, browser))) {
    filenames.push(browser)
  }
  return filenames
}
