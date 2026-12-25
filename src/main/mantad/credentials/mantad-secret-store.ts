// Always report available to prevent plaintext fallback; throw on seal/unseal when the key is unavailable.
import type { SecretStore } from '../../../shared/secure-storage/secret-store'
import { sweepStaleRecordStaging } from './mantad-secret-key-record'
import {
  mantadSecretStatePath,
  resolveState,
  type MantadSecretStorePrepareOptions,
  type StoreState
} from './mantad-secret-key-resolution'
import { openMantadSecret, sealMantadSecret } from './mantad-secret-sealing'
import { describeMantadHostKeyGap } from './mantad-secret-protection-gap'

export type MantadSecretStore = SecretStore & {
  prepare(options: MantadSecretStorePrepareOptions): Promise<boolean>
}

export function createMantadSecretStore(
  log: (message: string) => void = (message) => console.warn(message)
): MantadSecretStore {
  let state: StoreState = { kind: 'pending' }
  const readyKey = (): Buffer => {
    if (state.kind === 'ready') {
      return state.key
    }
    throw new Error(
      state.kind === 'unavailable'
        ? state.message
        : 'mantad_secret_store_not_prepared — the headless secret store has not loaded its key yet'
    )
  }
  return {
    isEncryptionAvailable: () => state.kind !== 'plaintext',
    encryptString: (plainText) => sealMantadSecret(readyKey(), plainText),
    decryptString: (cipher) => openMantadSecret(readyKey(), cipher),
    describeProtectionGap: () => {
      switch (state.kind) {
        case 'ready':
          return state.gap
        case 'unavailable':
          return state.message
        case 'plaintext':
          return state.reason
        case 'pending':
          return "Manta's headless server has not loaded its credential key yet."
      }
    },
    describeSealing: () => {
      switch (state.kind) {
        case 'ready':
          return { kind: 'host-key', warning: state.gap ?? describeMantadHostKeyGap(false) }
        case 'unavailable':
          return { kind: 'none', reason: state.message }
        case 'plaintext':
          return { kind: 'none', reason: state.reason }
        case 'pending':
          return {
            kind: 'none',
            reason: "Manta's headless server has not loaded its credential key yet."
          }
      }
    },
    async prepare(next) {
      sweepStaleRecordStaging(mantadSecretStatePath(next))
      state = await resolveState(next, log)
      return state.kind === 'ready'
    }
  }
}
