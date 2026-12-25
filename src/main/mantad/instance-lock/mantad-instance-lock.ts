// Lock before profile load to prevent concurrent writers; terminal daemons own separate endpoints
// and deliberately survive runtime lock release and restart.
import { randomUUID } from 'node:crypto'
import { linkSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { hostname, userInfo } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import {
  compareMantadProcessIdentity,
  readMantadProcessIncarnation,
  readMantadProcessName,
  readMantadProcessStartedAtMs,
  type MantadProcessIdentityVerdict,
  type MantadProcessIncarnation
} from './mantad-process-start-time'
import {
  assertMantadDataRootIsPrivate,
  MantadInstanceLockError,
  type MantadDataRootPrivacyHooks
} from './mantad-data-root-privacy'
import { isProcessAlive } from '../../daemon/endpoint/identity/daemon-process-inspection'
import { profileStateAccessMachineIdentity } from '../../persistence/profile-state/access/profile-state-access-identity'
import { mantadDataRootIsOnLocalDisk } from './mantad-data-root-locality'
import type { MantadReclaimHintRuntime } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-stale-lock-reclaim'
import { reclaimedUnexpectedExit } from '../host-lifecycle/mantad-unexpected-exit'
import type { MantadUnexpectedExit } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-unexpected-exit'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  mantadLockHolderLocality,
  mantadLockHolderUnverifiableError
} from './mantad-lock-holder-locality'
import {
  mantadLockPeer,
  mantadLockSelf,
  mantadPeerIsLiveCloneMachine
} from './mantad-lock-clone-machine'
import {
  MAX_MANTAD_LOCK_BYTES,
  readLockEntry,
  reclaimAndPublish,
  unlinkQuietly,
  type MantadLockRecoveryOwner
} from './mantad-instance-lock-reclaim'
import {
  describeLockHolder,
  parseMantadInstanceLockRecord,
  type MantadLockRecord
} from './mantad-instance-lock-record'
import { holdMantadInstanceLock, type MantadInstanceLock } from './mantad-instance-lock-hold'
import {
  mantadLockHolderPidNamespaceEnded,
  pathIsOnRootDevice,
  type MantadEndedPidNamespaceHooks
} from './mantad-lock-ended-pid-namespace'
import { hasErrorCode } from '../../../shared/errors/errno-code'

export const MANTAD_LOCK_FILE_NAME = 'mantad.lock'
// Allow old torn writes time to complete before treating garbled records as abandoned.
const GARBLED_LOCK_GRACE_MS = 10_000

export type MantadInstanceLockHooks = MantadDataRootPrivacyHooks &
  MantadEndedPidNamespaceHooks & {
    identity?: () => string
    version?: () => string
    now?: () => Date
    /** EPERM still proves the process exists. */
    processIsAlive?: (pid: number) => boolean
    startedAtMs?: (pid: number) => number | null
    incarnation?: (pid: number) => MantadProcessIncarnation | null
    ownerUid?: (pid: number) => number | null
    processName?: (pid: number) => string | null
    /** Only differs can reject a live PID’s identity. */
    holderIdentity?: (record: MantadLockRecord) => MantadProcessIdentityVerdict
    /** Desktop callers must first hold Electron’s single-instance lock to reclaim desktop records. */
    role?: 'mantad' | 'desktop'
    /** Tighten and verify data-root permissions; defaults to on for the mantad role only. */
    enforcePrivateDataRoot?: boolean
    machineIdentity?: () => string | null
    /** Establishes locality for legacy machine-less records. */
    dataRootIsOnLocalDisk?: (dataRoot: string) => boolean
    /** Explicit stale-reclaim confirmation permits judging otherwise unverifiable PIDs locally. */
    reclaimConfirmed?: (record: MantadLockRecord, role: 'holder' | 'recovery-owner') => boolean
    reclaimHintRuntime?: MantadReclaimHintRuntime | null
    bootStartedAtMs?: () => number | null
    /** Another process now holds the lock, so this one no longer has the data root to itself. */
    onExclusivityLost?: () => void
  }

function defaultIdentity(): string {
  // POSIX names can repeat across containers; filesystem permissions enforce numeric UIDs.
  return process.platform === 'win32'
    ? (userInfo().username ?? 'unknown')
    : String(process.getuid?.() ?? 'unknown')
}

/** Reclaim dead holders only; preserve live or foreign-identity ownership. */
export function acquireMantadInstanceLock(
  dataRoot: string,
  hooks: MantadInstanceLockHooks = {}
): MantadInstanceLock {
  const identity = (hooks.identity ?? defaultIdentity)()
  const isAlive = hooks.processIsAlive ?? isProcessAlive
  const readStartedAt = hooks.startedAtMs ?? readMantadProcessStartedAtMs
  const readIncarnation = hooks.incarnation ?? readMantadProcessIncarnation
  const holderIdentity =
    hooks.holderIdentity ??
    ((holder: MantadLockRecord) =>
      compareMantadProcessIdentity(holder.pid, holder, {
        startedAtMs: readStartedAt,
        incarnation: readIncarnation,
        ownerUid: hooks.ownerUid,
        platform: hooks.platform
      }))

  try {
    mkdirSync(dataRoot, { recursive: true, mode: 0o700 })
  } catch (error) {
    throw new MantadInstanceLockError(
      'mantad_data_root_unusable',
      `Cannot create the mantad data root ${dataRoot}: ${errorMessage(error)}`
    )
  }
  // Desktop profiles retain existing permissions; mantad tightens its own roots.
  if (hooks.enforcePrivateDataRoot ?? (hooks.role ?? 'mantad') === 'mantad') {
    assertMantadDataRootIsPrivate(dataRoot, hooks)
  }

  const lockPath = join(dataRoot, MANTAD_LOCK_FILE_NAME)
  const machineIdentity = (hooks.machineIdentity ?? profileStateAccessMachineIdentity)()
  const record: MantadLockRecord = {
    pid: process.pid,
    startedAtMs: readStartedAt(process.pid),
    ...readIncarnation(process.pid),
    identity,
    version: (hooks.version ?? (() => process.env.MANTA_VERSION ?? 'unknown'))(),
    acquiredAt: (hooks.now ?? (() => new Date()))().toISOString(),
    nonce: randomUUID(),
    role: hooks.role ?? 'mantad',
    ...(machineIdentity ? { machineIdentity } : {}),
    host: hostname()
  }
  const serialized = JSON.stringify(record)
  const platform = hooks.platform ?? process.platform
  const self = mantadLockSelf(record, Date.parse(record.acquiredAt), hooks.bootStartedAtMs?.())

  // Stage then hard-link so canonical records are always complete and never overwrite a holder.
  const publishContents = (contents: string): boolean => {
    const staged = `${lockPath}.staged-${process.pid}-${randomUUID()}`
    try {
      writeFileSync(staged, contents, { flag: 'wx', mode: 0o600 })
      linkSync(staged, lockPath)
      return true
    } catch (error) {
      if (hasErrorCode(error, 'EEXIST')) {
        return false
      }
      throw new MantadInstanceLockError(
        'mantad_data_root_unusable',
        `Cannot write the mantad instance lock ${lockPath}: ${errorMessage(error)}`
      )
    } finally {
      unlinkQuietly(staged)
    }
  }
  const publish = (): boolean => publishContents(serialized)

  const lockFor = (
    previousUnexpectedExit: MantadUnexpectedExit | null = null,
    reclaimedContents?: string
  ): MantadInstanceLock =>
    holdMantadInstanceLock(lockPath, record, publish, {
      previousUnexpectedExit,
      restoreReclaimedRecord: reclaimedContents
        ? () => {
            try {
              publishContents(reclaimedContents)
            } catch {
              // Losing the notice is better than failing the caller's release.
            }
          }
        : undefined,
      onExclusivityLost: hooks.onExclusivityLost ?? (() => {})
    })
  let existingContents: string | null = null
  for (let attempt = 0; attempt < 3; attempt++) {
    if (publish()) {
      return lockFor()
    }
    const entry = readLockEntry(lockPath)
    if (entry.state === 'present') {
      existingContents = entry.record
      break
    }
    if (entry.state === 'unreadable') {
      throw new MantadInstanceLockError(
        'mantad_instance_lock_unreadable',
        `The mantad instance lock at ${lockPath} is unreadable or larger than ${MAX_MANTAD_LOCK_BYTES} bytes. Refusing to reclaim it without proof that its holder has exited. Stop mantad and remove the stale lock manually.`
      )
    }
  }
  if (existingContents === null) {
    throw new MantadInstanceLockError(
      'mantad_instance_lock_held',
      `The mantad instance lock at ${lockPath} changed hands during acquisition. Retry.`
    )
  }

  const dataRootIsLocal = (): boolean =>
    (hooks.dataRootIsOnLocalDisk ?? mantadDataRootIsOnLocalDisk)(dataRoot)
  const judgedHere = (holder: MantadLockRecord, role: 'holder' | 'recovery-owner'): boolean => {
    const peer = mantadLockPeer(holder, role === 'holder' ? lockPath : null)
    const locality = mantadLockHolderLocality(peer, self, dataRootIsLocal, platform)
    return (
      locality === 'local' || (locality === 'unknown' && !!hooks.reclaimConfirmed?.(holder, role))
    )
  }
  // A WSL distro restarted on the same kernel leaves its old namespace's records behind.
  const namespaceEnded = (holder: MantadLockRecord, role: 'holder' | 'recovery-owner'): boolean =>
    mantadLockHolderPidNamespaceEnded(
      mantadLockPeer(holder, role === 'holder' ? lockPath : null),
      self,
      dataRootIsLocal,
      platform,
      { dataRootOnRootDevice: () => pathIsOnRootDevice(dataRoot), ...hooks }
    )
  const recoveryOwner: MantadLockRecoveryOwner = {
    record: serialized,
    exited: (ownerRecord) => {
      const owner = parseMantadInstanceLockRecord(ownerRecord)
      return Boolean(
        owner &&
        owner.identity === identity &&
        ((judgedHere(owner, 'recovery-owner') &&
          (!isAlive(owner.pid) || holderIdentity(owner) === 'differs')) ||
          namespaceEnded(owner, 'recovery-owner'))
      )
    }
  }
  const existing = parseMantadInstanceLockRecord(existingContents)
  if (!existing) {
    // Old torn writes become reclaimable only after the writer grace period.
    if (garbledLockIsAbandoned(lockPath)) {
      reclaimAndPublish(lockPath, dataRoot, existingContents, publish, recoveryOwner)
      return lockFor()
    }
    throw new MantadInstanceLockError(
      'mantad_instance_lock_held',
      `The mantad instance lock at ${lockPath} is still being written by another process. Retry.`
    )
  }
  if (existing.identity !== identity) {
    throw new MantadInstanceLockError(
      'mantad_instance_lock_foreign_identity',
      `The mantad data root ${dataRoot} is locked by identity ${existing.identity} (pid ` +
        `${existing.pid}); this process runs as ${identity}. Two identities sharing one data ` +
        'root corrupts it. Give each its own MANTA_USER_DATA.'
    )
  }
  const holder = mantadLockPeer(existing, lockPath)
  if (namespaceEnded(existing, 'holder')) {
    reclaimAndPublish(lockPath, dataRoot, existingContents, publish, recoveryOwner)
    return lockFor(
      reclaimedUnexpectedExit(existing, record, self.bootStartedAtMs),
      existingContents
    )
  }
  if (!judgedHere(existing, 'holder')) {
    // Foreign/unverifiable PIDs prove neither absence nor reuse here.
    throw mantadLockHolderUnverifiableError({
      holder: `${describeLockHolder(existing)} (pid ${existing.pid}, started ${existing.acquiredAt})`,
      foreign: mantadLockHolderLocality(holder, self, dataRootIsLocal, platform) === 'foreign',
      ...(mantadPeerIsLiveCloneMachine(holder, self, dataRootIsLocal, platform)
        ? { cloneMachine: { role: hooks.role ?? 'mantad' } }
        : {}),
      dataRoot,
      lockPath,
      hintRuntime:
        hooks.reclaimHintRuntime !== undefined
          ? hooks.reclaimHintRuntime
          : hooks.role === 'desktop'
            ? null
            : { execPath: process.execPath, entry: process.argv[1] }
    })
  }
  // Electron’s already-held lock proves other desktop instances absent despite PID reuse.
  const staleDesktopRecord = hooks.role === 'desktop' && existing.role === 'desktop'
  const verdict = staleDesktopRecord || !isAlive(existing.pid) ? null : holderIdentity(existing)
  if (verdict === 'unproven' && !existing.bootId) {
    throw possiblyReusedPidError(lockPath, existing, hooks.processName ?? readMantadProcessName)
  }
  if (verdict !== null && verdict !== 'differs') {
    throw new MantadInstanceLockError(
      'mantad_instance_lock_held',
      `${describeLockHolder(existing)} (pid ${existing.pid}, started ` +
        `${existing.acquiredAt || 'unknown'}) already owns the data root ${dataRoot}. Stop it ` +
        'before starting another, or use a different MANTA_USER_DATA.'
    )
  }
  reclaimAndPublish(lockPath, dataRoot, existingContents, publish, recoveryOwner)
  return lockFor(reclaimedUnexpectedExit(existing, record, self.bootStartedAtMs), existingContents)
}

function possiblyReusedPidError(
  lockPath: string,
  existing: MantadLockRecord,
  processName: (pid: number) => string | null
): MantadInstanceLockError {
  const name = processName(existing.pid)
  const holder = existing.role === 'desktop' ? 'the Manta desktop app' : 'mantad'
  return new MantadInstanceLockError(
    'mantad_instance_lock_held',
    `The mantad instance lock at ${lockPath} names pid ${existing.pid}, which is still running ` +
      `(as ${name ? `"${name}"` : 'an unknown program'}). This lock, written by ${holder} at ` +
      `${existing.acquiredAt}, does not record which boot it came from, so Manta cannot tell ` +
      `whether that process is still ${holder} or an unrelated program that reused the PID. ` +
      `If you are sure ${holder} is not running for this data root, delete ${lockPath} and ` +
      'try again, or use a different MANTA_USER_DATA.'
  )
}

function garbledLockIsAbandoned(lockPath: string): boolean {
  try {
    return Date.now() - statSync(lockPath).mtimeMs > GARBLED_LOCK_GRACE_MS
  } catch {
    return false
  }
}
