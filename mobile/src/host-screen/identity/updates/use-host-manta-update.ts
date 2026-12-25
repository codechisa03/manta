import { useCallback, useSyncExternalStore } from 'react'
import {
  readHostMantaUpdateState,
  subscribeHostMantaUpdate,
  subscribeHostMantaUpdates,
  type HostMantaUpdate
} from './host-manta-update'

/** The version a restart the phone asked for is heading to, while the computer is away. */
export function useHostMantaRestartingTo(key: string): string | null {
  const restartingTo = (): string | null => {
    const entry = readHostMantaUpdateState(key).entry
    return entry?.phase === 'restarting' ? entry.targetVersion : null
  }
  return useSyncExternalStore(useKeySubscription(key), restartingTo, restartingTo)
}

/** The keys among these whose update passes `due`, joined by newlines: a string, so only a change in
 *  that set re-renders. */
export function useDueHostMantaUpdateKeys(
  keys: readonly string[],
  due: (update: HostMantaUpdate) => boolean
): string {
  const dueKeys = (): string => keys.filter((key) => due(readHostMantaUpdateState(key))).join('\n')
  return useSyncExternalStore(subscribeHostMantaUpdates, dueKeys, dueKeys)
}

export function useHostMantaUpdate(key: string): HostMantaUpdate {
  const snapshot = (): HostMantaUpdate => readHostMantaUpdateState(key)
  return useSyncExternalStore(useKeySubscription(key), snapshot, snapshot)
}

function useKeySubscription(key: string): (listener: () => void) => () => void {
  return useCallback((listener: () => void) => subscribeHostMantaUpdate(key, listener), [key])
}
