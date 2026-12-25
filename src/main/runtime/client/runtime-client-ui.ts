import { clientOnboardingUI } from './client-onboarding-ui'
import {
  getCommittedStoreTrustedMantaHooks,
  mutateStoreTrustedMantaHooks,
  updateStoreUIWithHookTrust
} from './mutate-trusted-manta-hooks'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { PersistedUIState } from '../../../shared/manta-profiles/persisted-ui-state-types'
import type { PersistedTrustedMantaHooks } from '../../../shared/workspace-setup/manta-yaml-hook-types'
import type { UiMutateMantaHookTrustParams } from '../../../shared/rpc-contract/client-ui/client-ui-hook-trust-params'
import type { FeatureInteractionId } from '../../../shared/feature-education/interactions/feature-interaction-catalog'

export type RuntimeClientUiHost = {
  getStore(): RuntimeStore | null
  getWindowId(): number | null
}

/** The saved UI state clients read and change, including which manta.yaml hooks a person trusts. */
export class RuntimeClientUi {
  constructor(private readonly host: RuntimeClientUiHost) {}

  read(): PersistedUIState {
    const store = this.host.getStore()
    if (!store?.getUI) {
      throw new Error('runtime_unavailable')
    }
    return clientOnboardingUI(store.getUI(), this.host.getWindowId())
  }

  update(updates: Partial<PersistedUIState>): PersistedUIState {
    const store = this.host.getStore()
    if (!store?.getUI || !store.updateUI) {
      throw new Error('runtime_unavailable')
    }
    store.updateUI(updates)
    return this.read()
  }

  recordFeatureInteraction(id: FeatureInteractionId): PersistedUIState {
    const store = this.host.getStore()
    if (!store?.recordFeatureInteraction) {
      throw new Error('runtime_unavailable')
    }
    return clientOnboardingUI(store.recordFeatureInteraction(id), this.host.getWindowId())
  }

  readCommittedHookTrust(): PersistedTrustedMantaHooks {
    return getCommittedStoreTrustedMantaHooks(this.host.getStore())
  }

  async mutateHookTrust(params: UiMutateMantaHookTrustParams): Promise<PersistedUIState> {
    const store = this.host.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    await mutateStoreTrustedMantaHooks(store, params)
    return this.read()
  }

  async updateWithHookTrust(updates: Partial<PersistedUIState>): Promise<PersistedUIState> {
    const store = this.host.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    await updateStoreUIWithHookTrust(store, updates)
    return this.read()
  }
}
