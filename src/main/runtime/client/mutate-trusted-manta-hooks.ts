import type { PersistedUIState } from '../../../shared/manta-profiles/persisted-ui-state-types'
import type { UiMutateMantaHookTrustParams } from '../../../shared/rpc-contract/client-ui/client-ui-hook-trust-params'
import {
  applyMantaHookTrustMutation,
  approvedMantaHookContentHashes,
  type MantaHookTrustKind
} from '../../../shared/workspace-setup/hooks/manta-hook-trust-entries'
import type {
  PersistedTrustedMantaHookRepo,
  PersistedTrustedMantaHooks
} from '../../../shared/workspace-setup/manta-yaml-hook-types'
import type { RuntimeStore } from '../construction/runtime-store-contract'

type HookTrustStore = Pick<
  RuntimeStore,
  'getUI' | 'updateUI' | 'runDurableMutation' | 'flushPendingOrThrowAsync'
>

const TRUST_KINDS: readonly MantaHookTrustKind[] = [
  'setup',
  'initialize',
  'refresh',
  'commands',
  'archive',
  'issueCommand',
  'vmRecipe'
]

type InFlightTrustWindow = {
  baseline: PersistedTrustedMantaHooks
  activeCount: number
}

// While a durable trust write is flushing, expose only approvals present in BOTH the last committed
// baseline and live state so uncommitted approvals stay invisible while revocations take effect immediately.
const inFlightTrustByStore = new WeakMap<object, InFlightTrustWindow>()
const committedTrustListenersByStore = new WeakMap<object, Set<(ui: PersistedUIState) => void>>()

function notifyCommittedTrustListeners(store: object, ui: PersistedUIState): void {
  committedTrustListenersByStore.get(store)?.forEach((listener) => listener(ui))
}

export function onCommittedStoreTrustedMantaHooks(
  store: object,
  listener: (ui: PersistedUIState) => void
): () => void {
  const listeners = committedTrustListenersByStore.get(store) ?? new Set()
  committedTrustListenersByStore.set(store, listeners)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      committedTrustListenersByStore.delete(store)
    }
  }
}

export function withCommittedStoreTrustedMantaHooks(
  store: Pick<RuntimeStore, 'getUI'> | null | undefined,
  ui: PersistedUIState
): PersistedUIState {
  const inFlight = store ? inFlightTrustByStore.get(store) : undefined
  if (!inFlight) {
    return ui
  }
  return {
    ...ui,
    trustedMantaHooks: intersectCommittedTrust(inFlight.baseline, ui.trustedMantaHooks ?? {})
  }
}

function intersectCommittedTrust(
  committed: PersistedTrustedMantaHooks,
  live: PersistedTrustedMantaHooks
): PersistedTrustedMantaHooks {
  const result: PersistedTrustedMantaHooks = {}
  for (const [repoId, committedEntry] of Object.entries(committed)) {
    const liveEntry = live[repoId]
    if (!liveEntry) {
      continue
    }
    const nextEntry: PersistedTrustedMantaHookRepo = {}
    if (committedEntry.all && liveEntry.all) {
      nextEntry.all = committedEntry.all
    }
    for (const kind of TRUST_KINDS) {
      const committedHashes = approvedMantaHookContentHashes(committed, repoId, kind)
      const liveSet = new Set(approvedMantaHookContentHashes(live, repoId, kind))
      const shared = committedHashes.filter((hash) => liveSet.has(hash))
      if (shared.length > 0 && committedEntry[kind]) {
        nextEntry[kind] = {
          contentHash: shared[0],
          approvedAt: committedEntry[kind].approvedAt,
          ...(shared.length > 1 ? { previousContentHashes: shared.slice(1) } : {})
        }
      }
    }
    if (Object.keys(nextEntry).length > 0) {
      result[repoId] = nextEntry
    }
  }
  return result
}

export function getCommittedStoreTrustedMantaHooks(
  store: Pick<RuntimeStore, 'getUI'> | null | undefined
): PersistedTrustedMantaHooks {
  const live = store?.getUI?.().trustedMantaHooks ?? {}
  const inFlight = store ? inFlightTrustByStore.get(store) : undefined
  return inFlight ? intersectCommittedTrust(inFlight.baseline, live) : live
}

function restoreUnchangedFields(
  store: HookTrustStore,
  previousUI: PersistedUIState,
  appliedUI: PersistedUIState,
  keys: readonly string[]
): void {
  if (!store.getUI || !store.updateUI) {
    return
  }
  const currentUI = store.getUI()
  const rollback: Partial<PersistedUIState> = {}
  let changed = false
  for (const key of keys) {
    if (Object.is(Reflect.get(currentUI, key), Reflect.get(appliedUI, key))) {
      Reflect.set(rollback, key, Reflect.get(previousUI, key))
      changed = true
    }
  }
  if (changed) {
    store.updateUI(rollback)
  }
}

async function runDurableUIUpdate(
  store: HookTrustStore,
  computeUpdates: (current: PersistedUIState) => Partial<PersistedUIState> | null
): Promise<PersistedUIState> {
  if (!store.getUI || !store.updateUI) {
    throw new Error('runtime_unavailable')
  }
  const existing = inFlightTrustByStore.get(store)
  const window: InFlightTrustWindow = existing ?? {
    baseline: store.getUI().trustedMantaHooks ?? {},
    activeCount: 0
  }
  window.activeCount += 1
  inFlightTrustByStore.set(store, window)
  try {
    let persisted: PersistedUIState
    if (store.runDurableMutation) {
      persisted = await store.runDurableMutation(() => {
        const previousUI = store.getUI!()
        const updates = computeUpdates(previousUI)
        if (!updates) {
          return { value: previousUI, persist: false }
        }
        store.updateUI!(updates)
        const appliedUI = store.getUI!()
        const keys = Object.keys(updates)
        return {
          value: appliedUI,
          writtenHostIds: [],
          rollback: () => restoreUnchangedFields(store, previousUI, appliedUI, keys),
          rollbackOnIndeterminate: true
        }
      })
    } else {
      const previousUI = store.getUI()
      const updates = computeUpdates(previousUI)
      if (!updates) {
        return previousUI
      }
      store.updateUI(updates)
      const appliedUI = store.getUI()
      const keys = Object.keys(updates)
      if (store.flushPendingOrThrowAsync) {
        try {
          await store.flushPendingOrThrowAsync({
            drainToStableGeneration: false,
            trackedOnly: true
          })
        } catch (error) {
          restoreUnchangedFields(store, previousUI, appliedUI, keys)
          throw error
        }
      }
      persisted = store.getUI()
    }
    window.baseline = persisted.trustedMantaHooks ?? {}
    return persisted
  } finally {
    window.activeCount -= 1
    if (window.activeCount === 0 && inFlightTrustByStore.get(store) === window) {
      inFlightTrustByStore.delete(store)
    }
    notifyCommittedTrustListeners(store, withCommittedStoreTrustedMantaHooks(store, store.getUI()))
  }
}

export function mutateStoreTrustedMantaHooks(
  store: HookTrustStore,
  mutation: UiMutateMantaHookTrustParams
): Promise<PersistedUIState> {
  return runDurableUIUpdate(store, (ui) => {
    const current = ui.trustedMantaHooks ?? {}
    const next = applyMantaHookTrustMutation(current, mutation)
    return next === current ? null : { trustedMantaHooks: next }
  })
}

export function updateStoreUIWithHookTrust(
  store: HookTrustStore,
  updates: Partial<PersistedUIState>
): Promise<PersistedUIState> {
  return runDurableUIUpdate(store, () => updates)
}
