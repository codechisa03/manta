// Cheap install facts only: nothing here may import the archive, staging or updater graph.
import { access, constants, mkdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { MantadTerminalCensus } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-terminal-census'
import {
  MANTAD_REMOTE_DIRNAME,
  mantadPendingActivationPath,
  mantadUpdateNoticePath,
  parseMantadServerTarballManifest,
  type MantadPendingActivationIntent
} from '../../../shared/remote-runtime/serve-supervisor/mantad-supervised-update-handoff'
import type {
  RemoteServerUpdateInstallOptions,
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { UpdateCheckOptions, UpdateStatus } from '../../../shared/updater/update-status-types'
import type { listLiveDaemonGenerations } from '../../daemon/launch/daemon-generation-liveness'
import {
  durableWriteTempPath,
  syncDirectory,
  writeFileDurableIfCurrent
} from '../../filesystem/durable-file-write'
import type { MantadShutdownTrigger } from '../host-lifecycle/mantad-lifecycle'
import type { downloadAndExtractMantadRelease } from './mantad-release-archive'
import type { LinuxServerArch, resolveMantadReleaseTarget } from './mantad-release-source'
import type { stageAndPreflightMantadRelease } from './mantad-remote-updater-staging'
import type { gcStandaloneMantadSlots } from './mantad-standalone-slot-gc'
import { MANTAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/mantad-distribution/mantad-standalone-executable'
import { setRemoteServerUpdaterUnavailable } from '../../runtime/hosts/management/remote-server-updater'
import { MANTAD_ACTIVATION_FILENAME } from '../../managed-server/activation/mantad-activation-record'
import {
  MANTAD_ACTIVATION_TRANSACTION_DIRNAME,
  MANTAD_ACTIVATION_TRANSACTION_FILENAME
} from '../../managed-server/activation/mantad-activation-transaction'

export function asLinuxServerArch(platform: NodeJS.Platform, arch: string): LinuxServerArch | null {
  if (platform !== 'linux') {
    return null
  }
  // arm64 stays gated off until tested on an arm64 Linux machine.
  return arch === 'x64' ? arch : null
}

/** The slot store may not exist yet; its nearest existing ancestor decides. */
export async function probeMantadRemoteStoreWritable(
  userDataPath: string,
  signal?: AbortSignal
): Promise<boolean> {
  let candidate = resolve(join(userDataPath, MANTAD_REMOTE_DIRNAME))
  for (;;) {
    signal?.throwIfAborted()
    try {
      await access(candidate, constants.W_OK)
      return true
    } catch (error) {
      if (
        typeof error !== 'object' ||
        error === null ||
        !('code' in error) ||
        error.code !== 'ENOENT'
      ) {
        return false
      }
      const parent = dirname(candidate)
      if (parent === candidate) {
        return false
      }
      candidate = parent
    }
  }
}

/** Every kind but `none` is eligible for supervised updates. */
export type StandaloneMantadInstallKind =
  | 'node-tarball'
  | 'package-template'
  | 'activated-slot'
  | 'standalone-bun'
  | 'none'

export async function classifyStandaloneMantadInstall(
  installRoot: string,
  userDataPath: string
): Promise<StandaloneMantadInstallKind> {
  const parentDir = dirname(resolve(installRoot))
  try {
    const manifest = parseMantadServerTarballManifest(
      await readFile(join(parentDir, 'VERSION'), 'utf8')
    )
    if (manifest) {
      await stat(join(parentDir, 'bin', 'manta-ide'))
      return manifest.runtime === 'standalone-bun' ? 'standalone-bun' : 'node-tarball'
    }
  } catch {
    // Not a base tarball; it may be a slot this profile activated.
  }
  const remoteRoot = resolve(join(userDataPath, MANTAD_REMOTE_DIRNAME))
  // The server resolves its own install root through links; the data root keeps its configured spelling.
  const real = (path: string): Promise<string> => realpath(path).catch(() => path)
  // The package's serve unpacks its server to <data>/mantad-artifacts/<target>/<build>.
  if (
    (await real(dirname(parentDir))) ===
    (await real(resolve(join(userDataPath, 'mantad-artifacts'))))
  ) {
    return (await stat(join(installRoot, MANTAD_STANDALONE_POSIX_EXECUTABLE)).catch(() => null))
      ? 'standalone-bun'
      : 'package-template'
  }
  if ((await real(parentDir)) !== (await real(remoteRoot))) {
    return 'none'
  }
  // A first cutover boots the candidate before the activation record is committed.
  const markers = [
    join(remoteRoot, MANTAD_ACTIVATION_FILENAME),
    join(remoteRoot, MANTAD_ACTIVATION_TRANSACTION_DIRNAME, MANTAD_ACTIVATION_TRANSACTION_FILENAME)
  ]
  for (const marker of markers) {
    if (await stat(marker).catch(() => null)) {
      return 'activated-slot'
    }
  }
  return 'none'
}

export type MantadRemoteUpdaterController = {
  getSnapshot: (runtimeId: string) => RemoteServerUpdaterSnapshot
  check: (runtimeId: string, options?: UpdateCheckOptions) => RemoteServerUpdaterSnapshot
  download: (runtimeId: string) => RemoteServerUpdaterSnapshot
  install: (
    runtimeId: string,
    options?: RemoteServerUpdateInstallOptions
  ) => Promise<RemoteServerUpdateInstallResult>
  close: () => Promise<void>
}

export function requireMantadUpdatePin(version: string | undefined): string {
  const pin = version?.trim()
  if (!pin) {
    throw new Error('remote_update_manual_required')
  }
  return pin
}

export type MantadRemoteUpdaterSetupOptions = {
  userDataPath: string
  installRoot: string
  arch: LinuxServerArch
  getShutdownTrigger: () => MantadShutdownTrigger | null
  getAppVersion?: () => string
  resolveRelease?: typeof resolveMantadReleaseTarget
  downloadRelease?: typeof downloadAndExtractMantadRelease
  stageRelease?: typeof stageAndPreflightMantadRelease
  gcUnpinnedSlots?: typeof gcStandaloneMantadSlots
  isSlotComplete?: (remoteDir: string) => Promise<boolean>
  collectTerminalCensus?: () => Promise<MantadTerminalCensus>
  listDaemonGenerations?: typeof listLiveDaemonGenerations
  writeIntent?: typeof writePendingMantadActivationIntent
  fetch?: (input: string, init?: RequestInit) => Promise<Response>
  /** Lets the install reply leave before the stop begins. */
  shutdownDelayMs?: number
}

/**
 * The cheap launch facts an automatic update needs: Linux, a supervisor that performs cutovers,
 * and not a managed slot. Nothing heavier may load unless this passes.
 */
export function mantadRemoteUpdaterLaunchArch(launch: {
  platform: NodeJS.Platform
  arch: string
  supervisorOwned: boolean
  supervised?: boolean
  managed: boolean
}): LinuxServerArch | null {
  return launch.supervisorOwned && !launch.managed
    ? asLinuxServerArch(launch.platform, launch.arch)
    : null
}

/** Startup entry. Loads the updater only for a launch and an install it can serve; every other launch pays two cheap checks at most. */
export async function configureMantadRemoteUpdaterForLaunch(
  launch: Parameters<typeof mantadRemoteUpdaterLaunchArch>[0],
  options: Pick<
    MantadRemoteUpdaterSetupOptions,
    'userDataPath' | 'installRoot' | 'getShutdownTrigger'
  >
): Promise<boolean> {
  const markManualStandalone = (): void => {
    if (!launch.managed) {
      if (launch.supervisorOwned || launch.supervised) {
        setRemoteServerUpdaterUnavailable('updater-unavailable', { manualOnly: true })
      } else {
        setRemoteServerUpdaterUnavailable('manual-service-update-required')
      }
    }
  }
  const arch = mantadRemoteUpdaterLaunchArch(launch)
  if (!arch) {
    markManualStandalone()
    return false
  }
  try {
    const kind = await classifyStandaloneMantadInstall(options.installRoot, options.userDataPath)
    if (kind === 'none' || !(await probeMantadRemoteStoreWritable(options.userDataPath))) {
      markManualStandalone()
      return false
    }
    const { configureMantadRemoteUpdater } = await import('./mantad-remote-updater')
    await configureMantadRemoteUpdater({ ...options, arch })
    return true
  } catch (error) {
    markManualStandalone()
    throw error
  }
}

export function defaultMantadAppVersion(): string {
  return process.env.MANTA_APP_VERSION ?? process.env.MANTA_VERSION ?? '0.0.0-mantad'
}

/** Read once at startup: the supervisor's note that the last install failed, for the client still waiting on it. */
export async function readInitialMantadUpdateStatus(userDataPath: string): Promise<UpdateStatus> {
  try {
    const notice: unknown = JSON.parse(await readFile(mantadUpdateNoticePath(userDataPath), 'utf8'))
    if (
      typeof notice === 'object' &&
      notice !== null &&
      'targetVersion' in notice &&
      typeof notice.targetVersion === 'string' &&
      'message' in notice &&
      typeof notice.message === 'string'
    ) {
      return {
        state: 'error',
        failurePhase: 'install',
        version: notice.targetVersion,
        message: notice.message,
        retryable: true
      }
    }
  } catch {
    // No readable notice: nothing failed that a client is waiting on.
  }
  return { state: 'idle' }
}

/** Durable before the reply: the supervisor acts on this file once this server has stopped. */
export async function writePendingMantadActivationIntent(
  userDataPath: string,
  intent: MantadPendingActivationIntent,
  /** A stop that lands before this resolves must leave no request: the supervisor would restart into the update. */
  signal?: Pick<AbortSignal, 'aborted' | 'throwIfAborted'>
): Promise<void> {
  const target = mantadPendingActivationPath(userDataPath)
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const published = await writeFileDurableIfCurrent(
    durableWriteTempPath(target),
    target,
    `${JSON.stringify(intent, null, 2)}\n`,
    () => !signal?.aborted,
    0o600
  )
  // The stop can land after the publish check answered, or during the rename. The request is only
  // read once this server has exited, and the exit waits for this, so withdrawing it here is in time.
  if (published && signal?.aborted) {
    await rm(target, { force: true })
    await syncDirectory(dirname(target))
  }
  signal?.throwIfAborted()
}
