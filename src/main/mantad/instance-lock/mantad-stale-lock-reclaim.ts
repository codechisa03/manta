// Shared-home locks need explicit operator confirmation: local silence cannot prove a remote holder exited.
import { readdirSync, statSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import {
  acquireMantadInstanceLock,
  MANTAD_LOCK_FILE_NAME,
  type MantadInstanceLockHooks
} from './mantad-instance-lock'
import { parseMantadInstanceLockRecord, type MantadLockRecord } from './mantad-instance-lock-record'
import { readBoundedLockFile } from './mantad-instance-lock-reclaim'
import {
  currentMantadPeerMachine,
  isSameBootForeignLinuxPidNamespace,
  mantadLockHolderLocality,
  type MantadPeerMachine
} from './mantad-lock-holder-locality'
import { MANTAD_LOCK_FRESH_MS, mantadLockPeer, mantadLockSelf } from './mantad-lock-clone-machine'
import {
  foreignNamespaceRefusal,
  type MantadEndedNamespaceReclaimHooks
} from './mantad-lock-ended-pid-namespace'
import { mantadDataRootIsOnLocalDisk } from './mantad-data-root-locality'
import { mantadLockHolderSocketIsDead } from './mantad-lock-holder-socket'
import { probeMantadEndpoint, type MantadEndpointProbe } from './mantad-endpoint-probe'
import { resolveUserDataPath } from '../host-runtime/mantad-app-paths'
import { readRuntimeMetadata } from '../../runtime/rpc/server/runtime-metadata'
import {
  RUNTIME_SOCKET_NAME_REGEX,
  runtimeSocketDirs
} from '../../runtime/rpc/server/runtime-rpc-socket-metadata'
import {
  MANTAD_RECLAIM_STALE_LOCK_FLAG,
  MANTAD_STALE_LOCK_DATA_ROOT_FLAG,
  MANTAD_STALE_LOCK_EXPECT_NONCE_FLAG,
  MANTAD_STALE_LOCK_RECLAIM_EXIT_CODES,
  type MantadReclaimHintRuntime,
  type MantadStaleLockEvidence,
  type MantadStaleLockReclaimStatus
} from '../../../shared/remote-runtime/mantad-lifecycle/mantad-stale-lock-reclaim'
import { isFileMissing } from '../../../shared/errors/errno-code'
import { errorMessage } from '../../../shared/errors/error-message'

export type MantadStaleLockReclaimHooks = MantadEndedNamespaceReclaimHooks & {
  now?: () => number
  hostname?: () => string
  bootId?: () => string | null
  linuxPidNs?: () => string | null
  bootStartedAtMs?: () => number | null
  machineIdentity?: () => string | null
  dataRootIsOnLocalDisk?: (dataRoot: string) => boolean
  probeEndpoint?: (endpoint: string) => Promise<MantadEndpointProbe>
  lockHooks?: MantadInstanceLockHooks
}

export type MantadStaleLockReclaimResult = {
  status: MantadStaleLockReclaimStatus
  exitCode: number
  lockPath: string
  message: string
  evidence?: MantadStaleLockEvidence
}

export async function reclaimStaleMantadInstanceLock(
  dataRoot: string,
  options: {
    yes: boolean
    expectNonce?: string
    hintRuntime: MantadReclaimHintRuntime | null
  },
  hooks: MantadStaleLockReclaimHooks = {}
): Promise<MantadStaleLockReclaimResult> {
  const lockPath = join(dataRoot, MANTAD_LOCK_FILE_NAME)
  const result = (
    status: MantadStaleLockReclaimStatus,
    message: string,
    evidence?: MantadStaleLockEvidence
  ): MantadStaleLockReclaimResult => ({
    status,
    exitCode: MANTAD_STALE_LOCK_RECLAIM_EXIT_CODES[status],
    lockPath,
    message,
    ...(evidence ? { evidence } : {})
  })
  const contents = readBoundedLockFile(lockPath)
  if (contents === null) {
    // Permission or I/O errors can hide a lock; only absence permits none.
    return lockIsAbsent(lockPath)
      ? result(
          'none',
          `No mantad instance lock at ${lockPath}. If a start reported a lock in another data ` +
            `root, re-run with ${MANTAD_STALE_LOCK_DATA_ROOT_FLAG} and the directory it named.`
        )
      : result('refused', `The lock ${lockPath} cannot be read. Check it by hand.`)
  }
  const holder = parseMantadInstanceLockRecord(contents)
  if (!holder) {
    return result('refused', `The lock ${lockPath} is not a complete record. Check it by hand.`)
  }
  if (options.expectNonce !== undefined && holder.nonce !== options.expectNonce) {
    return result('refused', 'The lock changed after you checked it. Check it again.')
  }
  const peerSelf = currentMantadPeerMachine(hooks)
  const checked = await checkStaleLock(dataRoot, lockPath, holder, peerSelf, hooks)
  if ('refusal' in checked) {
    return result('refused', `${checked.refusal} Not reclaiming ${lockPath}.`)
  }
  const { evidence, holderExited } = checked
  const took =
    `${holder.role === 'desktop' ? 'The Manta desktop app' : 'mantad'} pid ${evidence.pid} on ` +
    `host ${evidence.host} took ${lockPath} ${evidence.ageMinutes} minutes ago`
  const found = holderExited
    ? `${took}, in another PID namespace of this boot (such as a container since replaced). ` +
      'The socket it served no longer has a listener, so it has stopped.'
    : `${took}, in boot ${evidence.bootId} (this machine is now in boot ` +
      `${evidence.currentBootId}), and nothing answers on this machine at its endpoints. The ` +
      'host name and boot checks cannot rule out another machine with the same host name that ' +
      'shares this home.'
  if (!options.yes) {
    return result(
      'eligible',
      holderExited
        ? `${found}\nTo clear the lock, run the same command again with --yes added.`
        : `${found}\nMake sure no other machine sharing this home runs Manta for this profile, ` +
            'then run the same command again with --yes added.',
      evidence
    )
  }
  try {
    // Normal acquisition rechecks identity and atomically reclaims only this record.
    acquireMantadInstanceLock(dataRoot, {
      ...hooks.lockHooks,
      reclaimHintRuntime: options.hintRuntime,
      // Also reclaim abandoned reclaimers from earlier boots of this host.
      reclaimConfirmed: (record, role) =>
        role === 'holder'
          ? record.nonce === holder.nonce
          : record.host === holder.host && !!record.bootId && record.bootId !== peerSelf.bootId
    }).release()
  } catch (error) {
    return result('refused', errorMessage(error), evidence)
  }
  return result('reclaimed', `${found}\nReclaimed ${lockPath}. Manta can start now.`, evidence)
}

async function checkStaleLock(
  dataRoot: string,
  lockPath: string,
  holder: MantadLockRecord,
  peerSelf: MantadPeerMachine,
  hooks: MantadStaleLockReclaimHooks
): Promise<{ refusal: string } | { evidence: MantadStaleLockEvidence; holderExited: boolean }> {
  const bootId = peerSelf.bootId ?? null
  // Judge as a normal start does, so "a normal start reclaims it" stays true.
  const self = mantadLockSelf(peerSelf, (hooks.now ?? Date.now)(), hooks.bootStartedAtMs?.())
  const platform = hooks.platform ?? process.platform
  const peer = mantadLockPeer(holder, lockPath)
  const dataRootLocal = () => (hooks.dataRootIsOnLocalDisk ?? mantadDataRootIsOnLocalDisk)(dataRoot)
  const locality = mantadLockHolderLocality(peer, self, dataRootLocal, platform)
  if (locality === 'local') {
    return {
      refusal:
        'This machine can judge this lock itself, so a normal start reclaims it if its holder exited.'
    }
  }
  if (locality === 'foreign') {
    return { refusal: 'The lock was written by another machine (a different machine id).' }
  }
  const host = (hooks.hostname ?? hostname)()
  if (!holder.host) {
    return { refusal: 'The lock does not record which host wrote it (an older mantad wrote it).' }
  }
  const probe = hooks.probeEndpoint ?? probeMantadEndpoint
  const foreignNamespace = isSameBootForeignLinuxPidNamespace(peer, self, platform)
  const holderExited =
    foreignNamespace && (await mantadLockHolderSocketIsDead(dataRoot, holder, probe))
  // Another host name with this boot id is another container here, which the socket already judged.
  if (holder.host !== host && !holderExited) {
    return { refusal: `The lock was written on host ${holder.host}, not this host (${host}).` }
  }
  if (!holder.bootId || !bootId) {
    return { refusal: 'The lock or this machine has no boot id to compare.' }
  }
  if (foreignNamespace && !holderExited) {
    return {
      refusal: await foreignNamespaceRefusal(peer, self, dataRoot, dataRootLocal, hooks)
    }
  }
  const now = (hooks.now ?? Date.now)()
  const writtenMs = Math.max(Date.parse(holder.acquiredAt), statOrNull(lockPath)?.mtimeMs ?? now)
  if (!(now - writtenMs >= MANTAD_LOCK_FRESH_MS)) {
    return { refusal: `The lock is less than ${MANTAD_LOCK_FRESH_MS / 60_000} minutes old.` }
  }
  const endpoints = await holderEndpoints(dataRoot, holder.pid)
  if (!endpoints) {
    return { refusal: 'The runtime record in the data root cannot be read.' }
  }
  for (const endpoint of endpoints) {
    const answer = await probe(endpoint)
    if (answer === 'answers') {
      return {
        refusal: `Something on this machine answers at ${endpoint}, so it may still be running.`
      }
    }
    if (answer === 'unknown') {
      return { refusal: `Whether anything answers at ${endpoint} could not be checked.` }
    }
  }
  return {
    holderExited,
    evidence: {
      pid: holder.pid,
      host: holder.host,
      bootId: holder.bootId,
      currentBootId: bootId,
      ageMinutes: Math.round((now - writtenMs) / 60_000),
      nonce: holder.nonce
    }
  }
}

/** Null leaves endpoints unverifiable when runtime metadata is unreadable. */
async function holderEndpoints(dataRoot: string, pid: number): Promise<string[] | null> {
  const endpoints = new Set<string>()
  try {
    const metadata = readRuntimeMetadata(dataRoot)
    if (metadata?.pid === pid) {
      for (const transport of metadata.transports ?? []) {
        endpoints.add(transport.endpoint)
      }
    }
    for (const dir of runtimeSocketDirs(dataRoot)) {
      // A long data root relocates the holder's socket; it only listens in a dir this user can read.
      const entries = dir === dataRoot ? readdirSync(dir) : await readdir(dir).catch(() => [])
      entries
        .filter((entry) => RUNTIME_SOCKET_NAME_REGEX.exec(entry)?.[1] === String(pid))
        .forEach((entry) => endpoints.add(join(dir, entry)))
    }
  } catch {
    return null
  }
  return [...endpoints]
}

function lockIsAbsent(path: string): boolean {
  try {
    statSync(path)
    return false
  } catch (error) {
    return isFileMissing(error)
  }
}

function statOrNull(path: string): { mtimeMs: number } | null {
  try {
    return statSync(path)
  } catch {
    return null
  }
}

export function printMantadStaleLockReclaimResult(
  result: MantadStaleLockReclaimResult,
  json: boolean
): void {
  const output = json ? JSON.stringify(result) : result.message
  ;(json || result.status === 'reclaimed' ? console.log : console.error)(output)
}

export async function runMantadStaleLockReclaimCommandAndExit(argv: string[]): Promise<never> {
  const args = argv.slice(1)
  const json = args.includes('--json')
  const valueFlags = [MANTAD_STALE_LOCK_DATA_ROOT_FLAG, MANTAD_STALE_LOCK_EXPECT_NONCE_FLAG]
  const valueIndexes = valueFlags.map((flag) => args.indexOf(flag)).filter((index) => index !== -1)
  const valueOf = (flag: string): string | undefined => {
    const index = args.indexOf(flag)
    return index === -1 ? undefined : (args[index + 1] ?? '')
  }
  const dataRoot = valueOf(MANTAD_STALE_LOCK_DATA_ROOT_FLAG) ?? resolveUserDataPath()
  const expectNonce = valueOf(MANTAD_STALE_LOCK_EXPECT_NONCE_FLAG)
  const unknown = args.filter(
    (arg, index) =>
      !['--yes', '--json', ...valueFlags].includes(arg) && !valueIndexes.includes(index - 1)
  )
  // Reject missing flag values before they can select another data root or nonce.
  const badValue = (value: string | undefined): boolean =>
    value !== undefined && (!value.trim() || value.startsWith('-'))
  if (!dataRoot || badValue(dataRoot) || badValue(expectNonce) || unknown.length) {
    console.error(
      `Usage: mantad ${MANTAD_RECLAIM_STALE_LOCK_FLAG} [${MANTAD_STALE_LOCK_DATA_ROOT_FLAG} <dir>] [${MANTAD_STALE_LOCK_EXPECT_NONCE_FLAG} <nonce>] [--yes] [--json]`
    )
    process.exit(MANTAD_STALE_LOCK_RECLAIM_EXIT_CODES.refused)
  }
  const result = await reclaimStaleMantadInstanceLock(dataRoot, {
    yes: args.includes('--yes'),
    ...(expectNonce !== undefined ? { expectNonce } : {}),
    hintRuntime: { execPath: process.execPath, entry: process.argv[1] }
  })
  printMantadStaleLockReclaimResult(result, json)
  process.exit(result.exitCode)
}
