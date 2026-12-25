import { rm } from 'node:fs/promises'
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'
import { errorMessage } from '../../../shared/errors/error-message'
import type { MantadTerminalCensus } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-terminal-census'
import { mantadCandidateAwaitsCommit } from '../../../shared/remote-runtime/serve-supervisor/mantad-supervised-update-handoff'
import { withMantadActivationLock } from '../../managed-server/activation/mantad-activation-lock'
import { readMantadActivationRecordStrict } from '../../managed-server/activation/mantad-activation-record-store'
import type { MantadDaemonProtocolFacts } from '../../managed-server/activation/mantad-daemon-protocol-crossing'
import type { MantadHostTransport } from '../../managed-server/install/mantad-host-transport'
import { readRemoteMantadBuildHash } from '../../managed-server/install/mantad-remote-build-hash'
import { installMantadBundle } from '../../managed-server/install/mantad-remote-install'
import {
  MantadPreflightUnansweredError,
  preflightInstalledMantad
} from '../../managed-server/install/mantad-remote-preflight'
import { MANTAD_INSTALL_MODEL } from '../../managed-server/install/remote-install-model'
import { computeRemoteInstallDir } from '../../managed-server/install/remote-versioned-install'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  mayRunMantadOnBun,
  mantadRuntimePairOf
} from '../../../shared/remote-runtime/mantad-distribution/mantad-runtime-fallback'
import {
  noteMantadBunFailure,
  readMantadRuntimeFallbackState,
  recordMantadRuntimePair
} from '../../managed-server/activation/mantad-runtime-fallback-store'
import { downloadAndExtractMantadRelease, type ExtractedNodeMantad } from './mantad-release-archive'
import {
  installedMantadRuntime,
  mantadCoreArtifacts,
  mantadReleaseRuntimeIdentity
} from './mantad-release-runtime'
import type { LinuxServerArch, MantadReleaseTarget } from './mantad-release-source'
import { probeMantadRemoteStoreWritable } from './mantad-remote-updater-eligibility'
import { assertMantadTerminalRestartSafe } from './mantad-terminal-restart-safety'
import { cancellableTransport, gcStandaloneMantadSlots } from './mantad-standalone-slot-gc'

export type StagedMantadCandidate = {
  fullVersion: string
  appVersion: string
  buildHash: string
  remoteDir: string
  daemonProtocol: MantadDaemonProtocolFacts | null
  liveDaemonProtocols?: readonly number[] | null
}

export async function stageAndPreflightMantadRelease(options: {
  userDataPath: string
  installRoot: string
  arch: LinuxServerArch
  host: RemoteHostPlatform
  release: MantadReleaseTarget
  /** Cancels download, install, preflight and cleanup work; owned locks are still released. */
  signal?: AbortSignal
  downloadRelease?: typeof downloadAndExtractMantadRelease
  conn?: MantadHostTransport
  installBundle?: typeof installMantadBundle
  preflight?: typeof preflightInstalledMantad
  readBuildHash?: typeof readRemoteMantadBuildHash
  collectTerminalCensus?: () => Promise<MantadTerminalCensus>
  gcUnpinnedSlots?: typeof gcStandaloneMantadSlots
  onPercent: (percent: number) => void
}): Promise<StagedMantadCandidate> {
  const { signal } = options
  if (!(await probeMantadRemoteStoreWritable(options.userDataPath, signal))) {
    throw new Error('Update storage directory is not writable.')
  }
  const serverTarget = options.arch === 'arm64' ? 'linux-arm64-glibc' : 'linux-x64-glibc'
  const downloadRelease = options.downloadRelease ?? downloadAndExtractMantadRelease
  const installBundle = options.installBundle ?? installMantadBundle
  const preflightSlot = options.preflight ?? preflightInstalledMantad
  const readBuildHash = options.readBuildHash ?? readRemoteMantadBuildHash
  const gcSlots = options.gcUnpinnedSlots ?? gcStandaloneMantadSlots
  const conn = cancellableTransport(options.conn, signal)
  let stagingDir: string | null = null
  let installedSlotDir: string | null = null

  try {
    const extracted = await downloadRelease({
      userDataPath: options.userDataPath,
      release: options.release,
      signal,
      onProgress: (percent) => options.onPercent(Math.min(90, percent))
    })
    stagingDir = extracted.stagingDir
    if (compareAppVersions(extracted.appVersion, options.release.version) !== 0) {
      throw new Error(
        `Downloaded archive version (${extracted.appVersion}) does not match requested release (${options.release.version}).`
      )
    }
    if (extracted.runtime !== installedMantadRuntime()) {
      throw new Error(
        `Update ${options.release.version} cannot be applied automatically because that release uses a different server runtime. Update this server manually.`
      )
    }
    options.onPercent(92)
    const target = { conn, host: options.host, remoteHome: options.userDataPath, signal }
    type Build = ExtractedNodeMantad | Exclude<typeof extracted, { runtime: 'node' }>
    const slotDirOf = (build: Build): string =>
      computeRemoteInstallDir(MANTAD_INSTALL_MODEL, options.userDataPath, build.fullVersion, 'posix')
    const install = async (build: Build): Promise<void> => {
      installedSlotDir = slotDirOf(build)
      await installBundle(
        {
          conn,
          host: options.host,
          localMantadDir: build.mantadDir,
          target: serverTarget,
          nodeRuntimeArchive: () => Promise.reject(new Error('Bundled Node runtime required.')),
          bundledNodeExecutablePath: build.bundledNodeExecutablePath,
          expectedNodeSha256: build.nodeSha256,
          expectedNodeVersion: build.nodeVersion,
          requiredArtifacts: mantadCoreArtifacts(build.runtime),
          skipExecutableChmod: true,
          signal
        },
        build.fullVersion,
        installedSlotDir
      )
    }
    const qualify = (build: Build): ReturnType<typeof preflightInstalledMantad> =>
      preflightSlot({
        conn,
        host: options.host,
        remoteInstallDir: slotDirOf(build),
        probeDaemonsUnder: options.userDataPath,
        fullVersion: build.fullVersion,
        expectedRuntimeIdentity: mantadReleaseRuntimeIdentity(build),
        recordStartupQualification: true,
        signal
      })
    const underFence = <T>(run: () => Promise<T>): Promise<T | null> =>
      withMantadActivationLock<T | null>(target, run, () => null)
    /** Node goes in and proves it loads first, so a Bun build never runs without a way back. */
    const stageBun = async (
      bun: Exclude<typeof extracted, { runtime: 'node' }>
    ): Promise<{ build: Build; preflight: Awaited<ReturnType<typeof qualify>> }> => {
      const { fallback, bunVersion } = bun
      const record = await readMantadActivationRecordStrict(target)
      const before = await readMantadRuntimeFallbackState(target)
      if (!fallback || !bunVersion) {
        // A server first installed from a Bun download never had a Node partner to lose.
        if (before && !mantadRuntimePairOf(before, record.active)) {
          await install(bun)
          return { build: bun, preflight: await qualify(bun) }
        }
        throw new Error(
          `Update ${options.release.version} cannot be applied automatically because that release carries no Node server to fall back to. Update this server manually.`
        )
      }
      await install(fallback)
      const node = { build: fallback, preflight: await qualify(fallback) }
      if (!before || !mayRunMantadOnBun(before, bunVersion)) {
        return node
      }
      await install(bun)
      const pair = { bun: bun.fullVersion, node: fallback.fullVersion, bunRuntime: bunVersion }
      const paired = await underFence(() => recordMantadRuntimePair(target, pair))
      if (paired === null) {
        throw new Error('Another update or recovery is running on this server. Try again.')
      }
      if (!paired) {
        return node
      }
      try {
        return { build: bun, preflight: await qualify(bun) }
      } catch (error) {
        signal?.throwIfAborted()
        // No answer proves nothing about this Bun, so only this update goes to Node.
        if (!(error instanceof MantadPreflightUnansweredError)) {
          const reason = `It failed its load check: ${errorMessage(error)}`
          await underFence(() =>
            noteMantadBunFailure(target, bun.fullVersion, { kind: 'conclusive', reason }, () => {})
          )
        }
        return node
      }
    }
    let staged: { build: Build; preflight: Awaited<ReturnType<typeof qualify>> }
    if (extracted.runtime === 'node') {
      await install(extracted)
      options.onPercent(96)
      staged = { build: extracted, preflight: await qualify(extracted) }
    } else {
      staged = await stageBun(extracted)
    }
    const { build, preflight } = staged
    const remoteDir = slotDirOf(build)
    // Refused here, while the incumbent still serves: this build would not wait for the cutover's commit.
    if (!mantadCandidateAwaitsCommit(preflight.candidateCommit)) {
      throw new Error(
        `Update ${options.release.version} cannot be applied automatically because that release does not support supervised updates. Update this server manually.`
      )
    }
    const candidateDaemonProtocol = preflight.daemonProtocol ?? null
    await assertMantadTerminalRestartSafe({
      targetVersion: options.release.version,
      candidateDaemonProtocol,
      hostDaemonProtocols: preflight.liveDaemonProtocols,
      collectTerminalCensus: options.collectTerminalCensus,
      signal
    })
    const buildHash = await readBuildHash({ conn, host: options.host, signal }, remoteDir)
    signal?.throwIfAborted()
    return {
      fullVersion: build.fullVersion,
      appVersion: extracted.appVersion,
      buildHash,
      remoteDir,
      daemonProtocol: candidateDaemonProtocol,
      liveDaemonProtocols: preflight.liveDaemonProtocols
    }
  } catch (error) {
    if (installedSlotDir) {
      // The refused slot is unpinned here; a cancelled pass does nothing and a later one collects it.
      await gcSlots({
        userDataPath: options.userDataPath,
        host: options.host,
        installRoot: options.installRoot,
        conn,
        signal
      }).catch(() => undefined)
    }
    throw error
  } finally {
    if (stagingDir) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}
