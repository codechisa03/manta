/** Collects a standalone server's unused slots and runtimes. */
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { errorMessage } from '../../../shared/errors/error-message'
import { MANTAD_NODE_RUNTIME_MARKER_FILENAME } from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import {
  MANTAD_REMOTE_DIRNAME,
  mantadPendingActivationPath,
  parseMantadPendingActivationIntent
} from '../../../shared/remote-runtime/serve-supervisor/mantad-supervised-update-handoff'
import { canonicalPath } from '../../filesystem/nearest-existing-realpath'
import { daemonRuntimeDirFor } from '../../daemon/endpoint/publication/daemon-runtime-dir'
import { listLiveDaemonGenerations } from '../../daemon/launch/daemon-generation-liveness'
import { readMantadActivationRecordStrict } from '../../managed-server/activation/mantad-activation-record-store'
import type { MantadHostTransport } from '../../managed-server/install/mantad-host-transport'
import { createLocalMantadHostTransport } from '../../managed-server/install/mantad-local-host-transport'
import { gcOldMantadVersions } from '../../managed-server/install/mantad-remote-gc'
import {
  MANTAD_INSTALL_MODEL,
  remoteInstallVersionDirRegex
} from '../../managed-server/install/remote-install-model'
import { gcRemoteNodeRuntimeStore } from '../../managed-server/install/remote-node-runtime-store-gc'
import { computeRemoteInstallDir } from '../../managed-server/install/remote-versioned-install'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  emptyMantadRuntimeFallbackState,
  MANTAD_RUNTIME_FALLBACK_FILENAME,
  mantadRuntimePairOf,
  parseMantadRuntimeFallbackState
} from '../../../shared/remote-runtime/mantad-distribution/mantad-runtime-fallback'

/** Every work command must observe the cancel, including on a transport the caller built without it. */
export function cancellableTransport(
  conn: MantadHostTransport | undefined,
  signal: AbortSignal | undefined
): MantadHostTransport {
  if (!conn) {
    return createLocalMantadHostTransport({ signal })
  }
  return signal && conn.operationSignal !== signal
    ? (conn.withOperationSignal?.(signal) ?? conn)
    : conn
}

type SlotOwner = { version: string } | 'unknown' | 'outside'

/** The slot a path lives in; `unknown` is under the slot store but in no slot, `outside` is elsewhere. */
async function slotVersionOwning(path: string, remoteRoot: string): Promise<SlotOwner> {
  const below = relative(remoteRoot, await canonicalPath(path))
  if (below === '' || below === '..' || below.startsWith(`..${sep}`) || isAbsolute(below)) {
    return below === '' ? 'unknown' : 'outside'
  }
  const version = remoteInstallVersionDirRegex(MANTAD_INSTALL_MODEL).exec(below.split(sep)[0])?.[1]
  return version ? { version } : 'unknown'
}

async function readSlotRuntimePins(
  userDataPath: string,
  versions: readonly string[],
  signal: AbortSignal | undefined
): Promise<string[]> {
  const pins = new Set<string>()
  for (const version of versions) {
    signal?.throwIfAborted()
    const slotDir = computeRemoteInstallDir(MANTAD_INSTALL_MODEL, userDataPath, version, 'posix')
    const sha = await readFile(join(slotDir, MANTAD_NODE_RUNTIME_MARKER_FILENAME), {
      encoding: 'utf8',
      signal
    }).catch(() => '')
    signal?.throwIfAborted()
    if (/^[a-f0-9]{64}$/.test(sha.trim())) {
      pins.add(sha.trim())
    }
  }
  return [...pins]
}

export type StandaloneMantadGcResult =
  | { state: 'collected' }
  /** Nothing was removed because something live could not be tied to a slot. */
  | { state: 'blocked'; reason: string }

/** The one collector for a standalone profile's slots and runtimes, for staging and after a cutover settles. */
export async function gcStandaloneMantadSlots(options: {
  userDataPath: string
  host: RemoteHostPlatform
  /** The serving build's root: a slot, or the base package's mantad directory. */
  installRoot: string
  /** Slots no record names yet, such as a staged candidate. */
  keepSlotDirs?: readonly string[]
  /** Cancels the collection; lock and claim release still complete. */
  signal?: AbortSignal
  conn?: MantadHostTransport
  listDaemonGenerations?: typeof listLiveDaemonGenerations
}): Promise<StandaloneMantadGcResult> {
  const { userDataPath, host, signal } = options
  signal?.throwIfAborted()
  const conn = cancellableTransport(options.conn, signal)
  const remoteRoot = await canonicalPath(join(userDataPath, MANTAD_REMOTE_DIRNAME))
  const listGenerations = options.listDaemonGenerations ?? listLiveDaemonGenerations
  const blocked = (reason: string): StandaloneMantadGcResult => ({ state: 'blocked', reason })
  const generations = await listGenerations(daemonRuntimeDirFor(userDataPath), signal)
  if (!generations) {
    return blocked('a terminal daemon generation could not be identified or proven stopped')
  }
  const pinnedVersions = new Set<string>()
  for (const generation of generations) {
    signal?.throwIfAborted()
    // A daemon keeps running the bundle it started from, long after that slot stops being active or previous.
    const owner = generation.entryPath
      ? await slotVersionOwning(generation.entryPath, remoteRoot)
      : 'unknown'
    if (owner === 'unknown') {
      return blocked(
        `live terminal daemon v${generation.protocolVersion} runs from an unidentified bundle`
      )
    }
    if (owner !== 'outside') {
      pinnedVersions.add(owner.version)
    }
  }
  for (const dir of [options.installRoot, ...(options.keepSlotDirs ?? [])]) {
    signal?.throwIfAborted()
    const owner = await slotVersionOwning(dir, remoteRoot)
    if (owner !== 'unknown' && owner !== 'outside') {
      pinnedVersions.add(owner.version)
    }
  }
  signal?.throwIfAborted()
  let record
  try {
    record = await readMantadActivationRecordStrict({ conn, host, remoteHome: userDataPath, signal })
    signal?.throwIfAborted()
    const rawPending = await readFile(mantadPendingActivationPath(userDataPath), {
      encoding: 'utf8',
      signal
    }).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)))
    signal?.throwIfAborted()
    const pending = rawPending && parseMantadPendingActivationIntent(rawPending)?.candidateVersion
    if (pending) {
      pinnedVersions.add(pending)
    }
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    signal?.throwIfAborted()
    return blocked(errorMessage(error))
  }
  for (const version of [record.active, record.previous]) {
    if (version) {
      pinnedVersions.add(version)
    }
  }
  const rawRuntimes = await readFile(join(remoteRoot, MANTAD_RUNTIME_FALLBACK_FILENAME), {
    encoding: 'utf8',
    signal
  }).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : ''))
  signal?.throwIfAborted()
  const runtimes =
    rawRuntimes === null
      ? emptyMantadRuntimeFallbackState()
      : parseMantadRuntimeFallbackState(rawRuntimes)
  if (!runtimes) {
    return blocked('the server runtime record is unreadable')
  }
  const partners = [...pinnedVersions].flatMap(
    (version) => mantadRuntimePairOf(runtimes, version)?.node ?? []
  )
  const extraPinnedVersions = [...new Set([...pinnedVersions, ...partners])]
  const nodeRuntimePins = await readSlotRuntimePins(userDataPath, extraPinnedVersions, signal)
  await gcOldMantadVersions({
    conn,
    host,
    remoteHome: userDataPath,
    currentDirAbsPath: options.installRoot,
    record,
    extraPinnedVersions,
    nodeRuntimePins,
    removeIncomplete: true,
    signal
  })
  // With no slot left to name a runtime, the store still sweeps what nothing references.
  if (nodeRuntimePins.length === 0) {
    await gcRemoteNodeRuntimeStore(conn, host, userDataPath, { currentPins: [], signal })
  }
  signal?.throwIfAborted()
  return { state: 'collected' }
}
