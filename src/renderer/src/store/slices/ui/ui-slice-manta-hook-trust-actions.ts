import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { UISlice } from './ui-slice-contract'
import type { UiMutateMantaHookTrustParams } from '../../../../../shared/rpc-contract/client-ui/client-ui-hook-trust-params'
import type { PersistedTrustedMantaHooks } from '../../../../../shared/workspace-setup/manta-yaml-hook-types'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  applyMantaHookTrustMutation,
  isPairedRuntimeHostId,
  syncPairedHostMantaHookTrustMutation
} from '../../../runtime/repo-hooks/remote-manta-hook-trust'
import { sanitizeTrustedMantaHooks } from './ui-slice-hydration-sanitizers'
import type { AppStoreGet, AppStoreSet } from '../../types'

async function restoreLocalHookTrustFromHost(
  set: AppStoreSet,
  fallback: PersistedTrustedMantaHooks
): Promise<void> {
  try {
    const uiGet = typeof window !== 'undefined' ? window.api?.ui?.get : undefined
    if (typeof uiGet === 'function') {
      const ui = await uiGet()
      set({ trustedMantaHooks: sanitizeTrustedMantaHooks(ui?.trustedMantaHooks) })
      return
    }
  } catch {
    // Fall back to pre-mutation snapshot if reading host UI fails.
  }
  set({ trustedMantaHooks: fallback })
}

function showLocalSaveError(silent?: boolean): void {
  if (silent) {
    return
  }
  toast.error(translate('worktree.archiveTrust.saveFailed', "Couldn't save manta.yaml approval."), {
    description: translate(
      'worktree.archiveTrust.saveFailedDescription',
      'Check that the repository host is reachable, then try again.'
    )
  })
}

function persistLocalHookTrustMutation(
  set: AppStoreSet,
  mutation: UiMutateMantaHookTrustParams,
  options?: { silent?: boolean; force?: boolean }
): Promise<PersistedTrustedMantaHooks | null> | undefined {
  const runtimeCall = typeof window !== 'undefined' ? window.api?.runtime?.call : undefined
  if (typeof runtimeCall === 'function') {
    let previousLocal: PersistedTrustedMantaHooks = {}
    if (mutation.action === 'clear') {
      // Clear optimistically (fail-closed); approvals wait until durable persistence confirms.
      set((s) => {
        previousLocal = s.trustedMantaHooks
        const next = applyMantaHookTrustMutation(s.trustedMantaHooks, mutation)
        return next === s.trustedMantaHooks ? s : { trustedMantaHooks: next }
      })
    } else {
      set((s) => {
        previousLocal = s.trustedMantaHooks
        return s
      })
    }
    return runtimeCall({ method: 'ui.mutateMantaHookTrust', params: mutation })
      .then(async (response) => {
        if (response && typeof response === 'object' && 'ok' in response && response.ok) {
          const result = 'result' in response ? response.result : undefined
          const ui =
            result &&
            typeof result === 'object' &&
            'ui' in result &&
            result.ui &&
            typeof result.ui === 'object'
              ? result.ui
              : undefined
          const persisted = sanitizeTrustedMantaHooks(
            ui && 'trustedMantaHooks' in ui ? ui.trustedMantaHooks : undefined
          )
          set({ trustedMantaHooks: persisted })
          return persisted
        }
        await restoreLocalHookTrustFromHost(set, previousLocal)
        showLocalSaveError(options?.silent)
        return null
      })
      .catch(async (error) => {
        console.error('[manta-hook-trust] failed to persist local trust:', error)
        await restoreLocalHookTrustFromHost(set, previousLocal)
        showLocalSaveError(options?.silent)
        return null
      })
  }
  if (options?.force && mutation.action === 'clear') {
    // Derive forced desktop clears from authoritative desktop UI so an incomplete hydrated
    // renderer map cannot delete unrelated approvals or restore revoked entries.
    let previousLocal: PersistedTrustedMantaHooks = {}
    set((s) => {
      previousLocal = s.trustedMantaHooks
      const next = applyMantaHookTrustMutation(s.trustedMantaHooks, mutation)
      return next === s.trustedMantaHooks ? s : { trustedMantaHooks: next }
    })
    const uiGet = typeof window !== 'undefined' ? window.api?.ui?.get : undefined
    if (typeof uiGet === 'function') {
      return uiGet()
        .then(async (ui) => {
          const persisted = sanitizeTrustedMantaHooks(ui?.trustedMantaHooks)
          const next = applyMantaHookTrustMutation(persisted, mutation)
          if (next === persisted) {
            set({ trustedMantaHooks: persisted })
            return persisted
          }
          await window.api.ui.set({ trustedMantaHooks: next })
          set({ trustedMantaHooks: next })
          return next
        })
        .catch(async (error) => {
          console.error('[manta-hook-trust] failed to persist local trust:', error)
          await restoreLocalHookTrustFromHost(set, previousLocal)
          showLocalSaveError(options?.silent)
          return null
        })
    }
    const nextFallback = applyMantaHookTrustMutation(previousLocal, mutation)
    if (nextFallback === previousLocal) {
      return Promise.resolve(previousLocal)
    }
    return window.api.ui
      .set({ trustedMantaHooks: nextFallback })
      .then(() => nextFallback)
      .catch(async (error) => {
        console.error('[manta-hook-trust] failed to persist local trust:', error)
        await restoreLocalHookTrustFromHost(set, previousLocal)
        showLocalSaveError(options?.silent)
        return null
      })
  }
  let previousLocal: PersistedTrustedMantaHooks = {}
  let nextLocal: PersistedTrustedMantaHooks | null = null
  set((s) => {
    previousLocal = s.trustedMantaHooks
    const next = applyMantaHookTrustMutation(s.trustedMantaHooks, mutation)
    if (next === s.trustedMantaHooks) {
      return s
    }
    nextLocal = next
    return { trustedMantaHooks: next }
  })
  if (nextLocal === null) {
    return undefined
  }
  const submitted = nextLocal
  return window.api.ui
    .set({ trustedMantaHooks: submitted })
    .then(() => submitted)
    .catch(async (error) => {
      console.error('[manta-hook-trust] failed to persist local trust:', error)
      await restoreLocalHookTrustFromHost(set, previousLocal)
      showLocalSaveError(options?.silent)
      return null
    })
}

export function createMantaHookTrustActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  UISlice,
  | 'trustedMantaHooks'
  | 'markMantaHookScriptConfirmed'
  | 'markMantaHookRepoAlwaysTrusted'
  | 'clearMantaHookTrustForRepo'
> {
  return {
    trustedMantaHooks: {},
    markMantaHookScriptConfirmed: (repoId, kind, contentHash, hostId, options) => {
      const mutation: UiMutateMantaHookTrustParams = { action: 'confirm', repoId, kind, contentHash }
      if (isPairedRuntimeHostId(hostId)) {
        return syncPairedHostMantaHookTrustMutation(hostId, mutation, options)
      }
      return persistLocalHookTrustMutation(set, mutation)
    },
    markMantaHookRepoAlwaysTrusted: (repoId, hostId, options) => {
      const mutation: UiMutateMantaHookTrustParams = { action: 'alwaysTrust', repoId }
      if (isPairedRuntimeHostId(hostId)) {
        return syncPairedHostMantaHookTrustMutation(hostId, mutation, options)
      }
      return persistLocalHookTrustMutation(set, mutation)
    },
    clearMantaHookTrustForRepo: (repoId, hostId, options) => {
      const mutation: UiMutateMantaHookTrustParams = { action: 'clear', repoId }
      if (isPairedRuntimeHostId(hostId)) {
        // Also sweep any legacy pre-1.4.313 desktop trust residue whenever no local/SSH repo shares
        // this ID so relayed mobile archive checks cannot keep honoring a revoked approval.
        const hasDesktopRepoWithSameId = get().repos.some(
          (repo) => repo.id === repoId && !isPairedRuntimeHostId(getRepoExecutionHostId(repo))
        )
        const serverClear = syncPairedHostMantaHookTrustMutation(hostId, mutation, options)
        if (hasDesktopRepoWithSameId) {
          return serverClear
        }
        const desktopClear = persistLocalHookTrustMutation(set, mutation, {
          silent: options?.silent,
          force: true
        })
        return Promise.all([serverClear, desktopClear ?? Promise.resolve({})]).then(
          ([serverResult, desktopResult]) =>
            serverResult !== null && desktopResult !== null ? serverResult : null
        )
      }
      return persistLocalHookTrustMutation(set, mutation, options)
    }
  }
}
