import { uptime } from 'node:os'
import type { MantadUnexpectedExit } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-unexpected-exit'
import type { MantadLockRecord } from '../instance-lock/mantad-instance-lock-record'

/** A reclaimed mantad lock from this boot means that run died; without boot evidence a reboot cannot be ruled out. */
export function reclaimedUnexpectedExit(
  holder: MantadLockRecord,
  self: Pick<MantadLockRecord, 'bootId'>,
  // Linux reads the kernel boot time; elsewhere the OS uptime gives it.
  bootStartedAtMs: number = Date.now() - uptime() * 1000
): MantadUnexpectedExit | null {
  const sameBoot =
    holder.bootId && self.bootId
      ? holder.bootId === self.bootId
      : Date.parse(holder.acquiredAt) >= bootStartedAtMs
  return holder.role !== 'desktop' && sameBoot
    ? { pid: holder.pid, version: holder.version, acquiredAt: holder.acquiredAt }
    : null
}

let previousUnexpectedExit: MantadUnexpectedExit | null = null
let runFailed = false

/** A fatal stop keeps the instance lock, so the next start reports this run as unexpected. */
export function markMantadRunFailed(): void {
  runFailed = true
}

export function mantadRunFailed(): boolean {
  return runFailed
}

/** Set once from the startup lock acquisition, before readiness publishes health. */
export function recordMantadPreviousUnexpectedExit(exit: MantadUnexpectedExit | null): void {
  previousUnexpectedExit = exit
}

export function mantadPreviousUnexpectedExit(): MantadUnexpectedExit | null {
  return previousUnexpectedExit
}
