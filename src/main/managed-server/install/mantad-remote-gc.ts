// GC only mantad-owned slots; pin active, rollback, live-daemon and journal versions, skipping collection when recovery state is unreadable.
import type { MantadHostTransport } from './mantad-host-transport'
import {
  execCommand,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import { MANTAD_INSTALL_MODEL } from './remote-install-model'
import { gcOldRemoteInstallVersions } from './remote-install-gc'
import {
  mantadGcPinnedDirNames,
  mantadInstallDirNames,
  type MantadActivationRecord
} from '../activation/mantad-activation-record'
import {
  MANTAD_NEVER_LAUNCHED,
  mantadLivenessAnswerBlocksGc,
  mantadLivenessProbeCommand
} from './mantad-remote-launch'
import { gcRemoteNodeRuntimeStore } from './remote-node-runtime-store-gc'
import { mantadRuntimePartnerPins } from '../activation/mantad-runtime-fallback-store'
import { readMantadGcTransactionPins } from '../activation/mantad-gc-transaction-pins'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import { RELAY_REMOTE_DIR } from './remote-install-root'
import { mantadWindowsHomeOpCommand } from './mantad-remote-windows-node'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { MANTAD_INSTALL_COMPLETE_FILENAME } from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import { MANTAD_WINDOWS_LIVENESS_MANY_MARKER } from '../host-state/mantad-windows-host-script'

type MantadGcOptions = {
  conn: MantadHostTransport
  host: RemoteHostPlatform
  remoteHome: string
  currentDirAbsPath: string
  record: MantadActivationRecord
  /** A live daemon can still execute an outgoing bundle no longer active or previous; keep its bytes. */
  liveDaemonVersion?: string | null
  /** Further versions something still executes from, such as older daemon generations. */
  extraPinnedVersions?: readonly string[]
  /** Also collect unpinned, idle partial slots whose install lock is open. */
  removeIncomplete?: boolean
  /** Current executable hashes both pin runtimes and authorize runtime-store GC. */
  nodeRuntimePins?: readonly string[]
  /** Keep complete builds staged this recently; another desktop's deferred update may still want its own. */
  keepStagedWithinDays?: number
  signal?: AbortSignal
}

/** True when no stale version dir was left behind (skipped, kept or unlistable ones make it false). */
export async function gcOldMantadVersions(options: MantadGcOptions): Promise<boolean> {
  const keepDays = options.keepStagedWithinDays
  if (keepDays !== undefined && isWindowsRemoteHost(options.host)) {
    // The Windows host script cannot date staged builds, so keep them all.
    return false
  }
  const transaction = await readMantadGcTransactionPins(options)
  if (transaction.state === 'keep-all') {
    console.warn('[mantad-gc] An activation transaction is unreadable or unjournaled; skipping GC.')
    return false
  }
  let keptRecent = false
  const versionsClean = await gcOldRemoteInstallVersions(
    options.conn,
    MANTAD_INSTALL_MODEL,
    options.remoteHome,
    options.currentDirAbsPath,
    options.host,
    {
      pinnedDirNames: [
        ...mantadGcPinnedDirNames(options.record, options.liveDaemonVersion),
        ...mantadInstallDirNames(options.extraPinnedVersions ?? []),
        ...transaction.dirNames
      ],
      // Screen Windows candidates together, then recheck dead candidates individually under the GC claim.
      ...(isWindowsRemoteHost(options.host)
        ? { resolveExtraPinnedDirNames: (candidates) => windowsLiveCandidates(options, candidates) }
        : {
            resolveExtraPinnedDirNames: async (candidates) => {
              const recent =
                keepDays === undefined
                  ? []
                  : await recentlyStagedCandidates(options, candidates, keepDays)
              keptRecent = recent === null || recent.length > 0
              const partners = recent && (await runtimePartnerPins(options))
              return partners && [...recent, ...mantadInstallDirNames(partners)]
            }
          }),
      isDirLive: (dir) => isMantadInstallDirLive(options, dir),
      ...(options.removeIncomplete ? { removeIncomplete: true } : {}),
      signal: options.signal
    }
  )
  // Remove slots before runtimes so their references are released first.
  if (options.nodeRuntimePins?.length) {
    await gcRemoteNodeRuntimeStore(options.conn, options.host, options.remoteHome, {
      currentPins: options.nodeRuntimePins,
      signal: options.signal
    })
  }
  // A recent build kept now still needs pruning once it ages.
  return versionsClean && !keptRecent
}

/** Null when unreadable, which keeps every candidate. */
async function runtimePartnerPins(options: MantadGcOptions): Promise<string[] | null> {
  try {
    return await mantadRuntimePartnerPins(options, options.record)
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return null
  }
}

/** True unless the slot's mantad is proven not running from `dir`. */
export async function isMantadInstallDirLive(
  options: Pick<MantadGcOptions, 'conn' | 'host' | 'signal'>,
  dir: string
): Promise<boolean> {
  try {
    const probe = await execCommand(options.conn, mantadLivenessProbeCommand(options.host, dir), {
      wrapCommand: options.host.commandDialect !== 'powershell',
      signal: options.signal
    })
    return mantadLivenessAnswerBlocksGc(probe)
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    // Failed probes cannot prove the tree is idle.
    return true
  }
}

/** Null means unknown host state and keeps every candidate; otherwise pin anything not proven dead. */
async function windowsLiveCandidates(
  options: MantadGcOptions,
  candidates: readonly string[]
): Promise<readonly string[] | null> {
  const dirs = candidates.map((name) =>
    joinRemotePath(options.host, options.remoteHome, RELAY_REMOTE_DIR, name)
  )
  let output: string
  try {
    output = await execCommand(
      options.conn,
      mantadWindowsHomeOpCommand(options.host, options.remoteHome, 'liveness-many', dirs),
      { wrapCommand: false, signal: options.signal }
    )
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return null
  }
  const line = output
    .split(/\r?\n/u)
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate.startsWith(`${MANTAD_WINDOWS_LIVENESS_MANY_MARKER} `))
  const states = line?.slice(MANTAD_WINDOWS_LIVENESS_MANY_MARKER.length + 1).split(',') ?? []
  if (states.length !== candidates.length) {
    return null
  }
  return candidates.filter(
    (_name, index) => states[index] !== 'DEAD' && states[index] !== MANTAD_NEVER_LAUNCHED
  )
}

/** Null on any failure or unanswerable date, which keeps every candidate. */
async function recentlyStagedCandidates(
  options: MantadGcOptions,
  candidates: readonly string[],
  days: number
): Promise<readonly string[] | null> {
  if (!Number.isInteger(days) || days < 1) {
    return null
  }
  const checks = candidates.map((name) => {
    const marker = quotePosixShell(
      joinRemotePath(
        options.host,
        options.remoteHome,
        RELAY_REMOTE_DIR,
        name,
        MANTAD_INSTALL_COMPLETE_FILENAME
      )
    )
    // A find without -mtime must read as unknown, not as an old build.
    return (
      `if [ ! -e ${marker} ]; then :; elif recent=$(find ${marker} -mtime -${days} 2>/dev/null); then ` +
      `if [ -n "$recent" ]; then echo RECENT ${quotePosixShell(name)}; fi; else echo ERR; fi;`
    )
  })
  try {
    const output = await execCommand(options.conn, `${checks.join(' ')} echo ${RECENT_DONE}`, {
      signal: options.signal
    })
    const lines = output.split('\n').map((line) => line.trim())
    if (!lines.includes(RECENT_DONE) || lines.includes('ERR')) {
      return null
    }
    return candidates.filter((name) => lines.includes(`RECENT ${name}`))
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return null
  }
}

const RECENT_DONE = 'MANTAD_RECENT_STAGED_DONE'
