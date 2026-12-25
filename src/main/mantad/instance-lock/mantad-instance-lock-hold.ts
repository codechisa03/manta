// Holding the lock means re-proving it on every heartbeat, not only at acquisition.
import { dirname, relative, isAbsolute } from 'node:path'
import { unlinkSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { refreshMantadLockTimestamp } from './mantad-lock-timestamp'
import { startMantadLockHeartbeat } from './mantad-lock-clone-machine'
import { readBoundedLockFile, readBoundedLockFileAsync } from './mantad-instance-lock-reclaim'
import {
  describeLockHolder,
  parseMantadInstanceLockRecord,
  type MantadLockRecord
} from './mantad-instance-lock-record'
import type { MantadUnexpectedExit } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-unexpected-exit'
import { isFileMissing } from '../../../shared/errors/errno-code'

export type MantadInstanceLock = {
  readonly path: string
  readonly record: MantadLockRecord
  readonly previousUnexpectedExit: MantadUnexpectedExit | null
  /** `keepUnexpectedExit` puts back the crashed run's record this lock reclaimed, so the next
   * start still reports that run; for one-shot tools that must not consume the notice. */
  release(options?: { keepUnexpectedExit?: boolean }): void
}

const ownedProfileLocks = new Map<string, MantadLockRecord>()

export function ownsMantadProfileDirectory(
  directory: string,
  required?: MantadInstanceLock
): boolean {
  for (const [path, record] of ownedProfileLocks) {
    const child = relative(dirname(path), directory)
    if (required && (record !== required.record || path !== required.path || child !== '')) {
      continue
    }
    if (child.startsWith('..') || isAbsolute(child)) {
      continue
    }
    const current = parseMantadInstanceLockRecord(readBoundedLockFile(path) ?? '')
    if (current?.nonce === record.nonce && current.pid === process.pid) {
      return true
    }
  }
  return false
}

type MantadLockBeat = 'held' | 'lost' | 'unproven'

async function lockIsAbsent(lockPath: string): Promise<boolean> {
  try {
    await stat(lockPath)
    return false
  } catch (error) {
    // Unstattable (e.g. a Windows delete-pending file) proves nothing; the next beat retries.
    return isFileMissing(error)
  }
}

/**
 * Re-assert ownership: a removed lock lets the next starter in, so re-publish it or yield to its new holder.
 * A release can land at any await, so a released beat neither restores nor judges the lock.
 */
async function beatMantadInstanceLock(
  lockPath: string,
  record: MantadLockRecord,
  publish: () => boolean,
  isHeld: () => boolean
): Promise<MantadLockBeat> {
  let current = await readBoundedLockFileAsync(lockPath)
  if (current === null && (await lockIsAbsent(lockPath)) && isHeld()) {
    try {
      if (publish()) {
        console.warn(
          `[mantad] The instance lock ${lockPath} was removed while mantad ran; restored it.`
        )
        return 'held'
      }
    } catch (error) {
      console.warn('[mantad] could not restore the removed instance lock:', error)
      return 'unproven'
    }
    // Another starter published between the read and the restore.
    current = await readBoundedLockFileAsync(lockPath)
  }
  if (!isHeld()) {
    return 'unproven'
  }
  const holder = parseMantadInstanceLockRecord(current ?? '')
  if (!holder) {
    // Starters refuse unreadable records, and torn ones show up as a new holder by the next beat.
    console.warn(`[mantad] could not read the instance lock ${lockPath} to confirm ownership`)
    return 'unproven'
  }
  if (holder.nonce !== record.nonce) {
    console.error(
      `[mantad] ${describeLockHolder(holder)} (pid ${holder.pid}) took over the instance lock ` +
        `${lockPath}.`
    )
    return 'lost'
  }
  refreshMantadLockTimestamp(lockPath, record, isHeld)
  return 'held'
}

export function holdMantadInstanceLock(
  lockPath: string,
  record: MantadLockRecord,
  publish: () => boolean,
  {
    previousUnexpectedExit,
    restoreReclaimedRecord,
    onExclusivityLost
  }: {
    previousUnexpectedExit: MantadUnexpectedExit | null
    /** Republishes the reclaimed record without overwriting a successor's lock. */
    restoreReclaimedRecord?: () => void
    onExclusivityLost: () => void
  }
): MantadInstanceLock {
  ownedProfileLocks.set(lockPath, record)
  let released = false
  let lost = false
  let beating = false
  const isHeld = (): boolean => !released && !lost
  const stopHeartbeat = startMantadLockHeartbeat(() => {
    // A beat still waiting on a slow disk is not stacked; the next tick after it re-proves ownership.
    if (beating) {
      return
    }
    beating = true
    void beatMantadInstanceLock(lockPath, record, publish, isHeld)
      .then((beat) => {
        if (beat === 'lost' && isHeld()) {
          lost = true
          if (ownedProfileLocks.get(lockPath) === record) {
            ownedProfileLocks.delete(lockPath)
          }
          stopHeartbeat()
          onExclusivityLost()
        }
      })
      .finally(() => {
        beating = false
      })
  })
  return {
    path: lockPath,
    record,
    previousUnexpectedExit,
    release: (options) => {
      if (released) {
        return
      }
      released = true
      if (ownedProfileLocks.get(lockPath)?.nonce === record.nonce) {
        ownedProfileLocks.delete(lockPath)
      }
      stopHeartbeat()
      // Re-read ownership before unlinking so a successor’s live runtime cannot be unlocked.
      const current = parseMantadInstanceLockRecord(readBoundedLockFile(lockPath) ?? '')
      if (!current || current.nonce !== record.nonce) {
        return
      }
      try {
        unlinkSync(lockPath)
      } catch {
        // Dead-PID leftovers can be reclaimed on the next start.
      }
      if (options?.keepUnexpectedExit && previousUnexpectedExit) {
        restoreReclaimedRecord?.()
      }
    }
  }
}
