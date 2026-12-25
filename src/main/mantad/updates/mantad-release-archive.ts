import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../shared/app-lifecycle/identity/app-version'
import {
  MANTAD_NODE_RUNTIME_DIR_PREFIX,
  MANTAD_NODE_RUNTIME_MARKER_FILENAME,
  MANTAD_NODE_RUNTIME_POSIX_EXECUTABLE,
  MANTAD_RUNTIMES_DIRNAME,
  MANTAD_VERSION_FILENAME
} from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import {
  MANTAD_REMOTE_DIRNAME,
  parseMantadServerTarballManifest
} from '../../../shared/remote-runtime/serve-supervisor/mantad-supervised-update-handoff'
import {
  fetchWithVerifiedRedirects,
  mantadLinuxServerAssetName,
  resolveMantadReleaseBaseUrl,
  type MantadReleaseTarget
} from './mantad-release-source'
import { streamAndHashDownload } from './mantad-release-stream'
import { extractVerifiedMantadTar } from './mantad-release-tar'

const MANTAD_STAGING_DIR_PREFIX = '.staging-'
const MAX_VERSION_FILE_BYTES = 4 * 1024
const SHA256_PATTERN = /^[a-f0-9]{64}$/
const FULL_VERSION_PATTERN = /^\d+\.\d+\.\d+\+[a-f0-9]{12}$/

/** Where a Bun release keeps the Node server of the same version. */
export const MANTAD_RELEASE_FALLBACK_DIRNAME = 'mantad-node'

export type ExtractedNodeMantad = {
  runtime: 'node'
  mantadDir: string
  fullVersion: string
  nodeVersion: string
  nodeSha256: string
  bundledNodeExecutablePath: string
}

export type ExtractedMantadRelease =
  | (ExtractedNodeMantad & { stagingDir: string; topDir: string; appVersion: string })
  | {
      runtime: 'standalone-bun'
      stagingDir: string
      topDir: string
      mantadDir: string
      appVersion: string
      fullVersion: string
      bunVersion?: string
      fallback?: ExtractedNodeMantad
      nodeVersion?: undefined
      nodeSha256?: undefined
      bundledNodeExecutablePath?: undefined
    }

// Run under the profile's updater owner, before it hands out any scratch paths.
export async function cleanupStaleMantadStagingDirs(
  userDataPath: string,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted()
  const remoteRoot = join(userDataPath, MANTAD_REMOTE_DIRNAME)
  const entries = await readdir(remoteRoot, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    signal?.throwIfAborted()
    if (entry.isDirectory() && entry.name.startsWith(MANTAD_STAGING_DIR_PREFIX)) {
      await rm(join(remoteRoot, entry.name), { recursive: true, force: true }).catch(
        () => undefined
      )
    }
  }
  signal?.throwIfAborted()
}

async function readReleaseMarker(path: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  const info = await stat(path)
  if (!info.isFile() || info.size > MAX_VERSION_FILE_BYTES) {
    throw new Error(`Release archive contains an invalid marker at ${path}.`)
  }
  return readFile(path, { encoding: 'utf8', signal })
}

async function readExtractedNodeMantad(
  release: { topDir: string; mantadDir: string; fullVersion: string; nodeVersion: string },
  signal: AbortSignal | undefined
): Promise<ExtractedNodeMantad> {
  const { topDir, mantadDir, fullVersion, nodeVersion } = release
  if (!/^\d+\.\d+\.\d+$/u.test(nodeVersion)) {
    throw new Error('Release archive has incompatible target or Node metadata.')
  }
  const nodeSha256 = (
    await readReleaseMarker(join(mantadDir, MANTAD_NODE_RUNTIME_MARKER_FILENAME), signal)
  ).trim()
  if (!SHA256_PATTERN.test(nodeSha256)) {
    throw new Error('Release archive has an invalid mantad/.runtime-node digest.')
  }
  const bundledNodeExecutablePath = join(
    topDir,
    MANTAD_RUNTIMES_DIRNAME,
    `${MANTAD_NODE_RUNTIME_DIR_PREFIX}${nodeSha256}`,
    ...MANTAD_NODE_RUNTIME_POSIX_EXECUTABLE.split('/')
  )
  const bundledNode = await stat(bundledNodeExecutablePath)
  if (!bundledNode.isFile() || !(bundledNode.mode & 0o111)) {
    throw new Error('Release archive has no executable bundled Node runtime.')
  }
  return {
    runtime: 'node',
    mantadDir,
    fullVersion,
    nodeVersion,
    nodeSha256,
    bundledNodeExecutablePath
  }
}

async function readSlotVersion(mantadDir: string, expected: string, signal?: AbortSignal) {
  const found = (await readReleaseMarker(join(mantadDir, MANTAD_VERSION_FILENAME), signal)).trim()
  if (found !== expected || !FULL_VERSION_PATTERN.test(found)) {
    throw new Error(
      `Release archive mantad/.version (${found}) does not match VERSION (${expected}).`
    )
  }
  return found
}

export async function downloadAndExtractMantadRelease(options: {
  userDataPath: string
  release: MantadReleaseTarget
  baseUrlOverride?: string
  onProgress?: (percent: number) => void
  signal?: AbortSignal
  inactivityTimeoutMs?: number
  fetcher?: typeof fetch
}): Promise<ExtractedMantadRelease> {
  const { fixtureOrigin } = resolveMantadReleaseBaseUrl(options.baseUrlOverride)
  const { release, signal } = options
  signal?.throwIfAborted()
  const remoteRoot = join(options.userDataPath, MANTAD_REMOTE_DIRNAME)
  await mkdir(remoteRoot, { recursive: true, mode: 0o700 })
  const stagingDir = await mkdtemp(join(remoteRoot, MANTAD_STAGING_DIR_PREFIX))
  const archivePath = join(stagingDir, 'release.tar.gz')
  const extractDir = join(stagingDir, 'extracted')

  const downloadController = new AbortController()
  const combinedSignal = signal
    ? AbortSignal.any([signal, downloadController.signal])
    : downloadController.signal
  try {
    const { response } = await fetchWithVerifiedRedirects(release.tarballUrl, {
      fixtureOrigin,
      signal: combinedSignal,
      headersTimeoutOnly: true,
      fetcher: options.fetcher
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error(`Failed to download ${release.assetName} (HTTP ${response.status}).`)
    }
    const actualSha256 = await streamAndHashDownload(response, archivePath, {
      onProgress: options.onProgress,
      inactivityTimeoutMs: options.inactivityTimeoutMs,
      downloadController,
      signal
    })
    if (actualSha256 !== release.expectedSha256.toLowerCase()) {
      throw new Error(
        `SHA-256 mismatch for ${release.assetName}: expected ${release.expectedSha256}, got ${actualSha256}.`
      )
    }

    signal?.throwIfAborted()
    await mkdir(extractDir, { mode: 0o700 })
    await extractVerifiedMantadTar(archivePath, join(stagingDir, 'release.tar'), extractDir, signal)

    const entries = await readdir(extractDir, { withFileTypes: true })
    if (entries.length !== 1 || !entries[0].isDirectory()) {
      throw new Error(`Expected one top-level directory in ${release.assetName}.`)
    }
    const topDir = join(extractDir, entries[0].name)
    const versionInfo = parseMantadServerTarballManifest(
      await readReleaseMarker(join(topDir, 'VERSION'), signal)
    )
    if (
      !versionInfo ||
      !isValidAppVersion(versionInfo.appVersion) ||
      !FULL_VERSION_PATTERN.test(versionInfo.mantadVersion)
    ) {
      throw new Error(`Release archive ${release.assetName} has an invalid VERSION file.`)
    }
    if (
      !isValidAppVersion(release.version) ||
      compareAppVersions(versionInfo.appVersion, release.version) !== 0
    ) {
      throw new Error(
        `Downloaded archive version (${versionInfo.appVersion}) does not match requested release (${release.version}).`
      )
    }
    const arch = release.assetName === mantadLinuxServerAssetName('arm64') ? 'arm64' : 'x64'
    if (
      release.assetName !== mantadLinuxServerAssetName(arch) ||
      versionInfo.target !== `linux-${arch}-glibc`
    ) {
      throw new Error(`Release archive ${release.assetName} has incompatible target metadata.`)
    }
    const mantadDir = join(topDir, 'mantad')
    const fullVersion = await readSlotVersion(mantadDir, versionInfo.mantadVersion, signal)
    if (versionInfo.runtime === 'standalone-bun') {
      for (const rel of ['mantad', 'bin/manta-terminal-host', 'bin/manta-sidecar']) {
        const entryStat = await stat(join(mantadDir, ...rel.split('/')))
        if (!entryStat.isFile() || !(entryStat.mode & 0o111)) {
          throw new Error(`Release archive is missing executable mantad/${rel}.`)
        }
      }
      const { bunVersion, fallback } = versionInfo
      const fallbackDir = join(topDir, MANTAD_RELEASE_FALLBACK_DIRNAME)
      const node = fallback
        ? await readExtractedNodeMantad(
            {
              topDir,
              mantadDir: fallbackDir,
              fullVersion: await readSlotVersion(fallbackDir, fallback.mantadVersion, signal),
              nodeVersion: fallback.nodeVersion
            },
            signal
          )
        : undefined
      signal?.throwIfAborted()
      return {
        runtime: 'standalone-bun',
        stagingDir,
        topDir,
        mantadDir,
        appVersion: versionInfo.appVersion,
        fullVersion,
        ...(bunVersion ? { bunVersion } : {}),
        ...(node ? { fallback: node } : {})
      }
    }
    const node = await readExtractedNodeMantad(
      { topDir, mantadDir, fullVersion, nodeVersion: versionInfo.nodeVersion },
      signal
    )
    signal?.throwIfAborted()
    return { ...node, stagingDir, topDir, appVersion: versionInfo.appVersion }
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch((cleanupError: unknown) => {
      throw new AggregateError([error, cleanupError], 'Release staging and scratch cleanup failed.')
    })
    signal?.throwIfAborted()
    throw error
  }
}
