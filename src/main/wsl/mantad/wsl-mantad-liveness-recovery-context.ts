/** What liveness recovery reaches for one supervised distro (see recoverWslMantad). */
import type { WslMantadConnection } from './wsl-mantad-connection-types'
import type { WslMantadConnectionStatus } from './wsl-mantad-connection-status'
import { cancellableWait } from './wsl-mantad-liveness-monitor'
import type { WslMantadRecoveryContext } from './wsl-mantad-liveness-recovery'
import {
  noteSupervisedLaunchRefusal,
  type Supervised,
  type WslMantadLivenessDependencies,
  type WslMantadTimer
} from './wsl-mantad-liveness-state'

export function supervisedRecoveryContext(
  entry: Supervised,
  deps: WslMantadLivenessDependencies,
  supervisor: {
    now: () => number
    schedule: (delayMs: number, task: () => void) => WslMantadTimer
    publish: (status: WslMantadConnectionStatus) => void
    arm: (connection: WslMantadConnection) => Promise<void>
  }
): WslMantadRecoveryContext {
  const generation = entry.generation
  // Recovery is never a user act: its reconnect re-checks the distro runs right before spawning.
  const { requireRunning } = deps
  return {
    distro: entry.distro,
    backoff: entry.backoff,
    now: supervisor.now,
    current: () => entry.generation === generation,
    wait: (delayMs) => cancellableWait(entry, supervisor.schedule, delayMs),
    publish: supervisor.publish,
    ensure: (options) =>
      deps.manager.ensure(entry.distro, { ...options, requireRunning }).catch((error: unknown) => {
        noteSupervisedLaunchRefusal(entry, error, generation)
        throw error
      }),
    collectCensus: deps.collectCensus,
    arm: supervisor.arm,
    readRunning: () => deps.readRunning({ distro: entry.distro })
  }
}
