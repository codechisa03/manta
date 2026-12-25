import {
  MANTA_ACCOUNT_APPROVE_IN_BROWSER_RUNTIME_CAPABILITY,
  MANTA_ACCOUNT_SERVER_SIGN_IN_RUNTIME_CAPABILITY
} from '../../shared/manta-account-runtime-capabilities'
import type { MantaServerSignIn } from './manta-server-sign-in'

export type MantaServerSignInSource = MantaServerSignIn | (() => Promise<MantaServerSignIn>)

let installedSource: MantaServerSignInSource | null = null
let resolvedInstance: MantaServerSignIn | null = null
let loadingPromise: Promise<MantaServerSignIn | null> | null = null
let generation = 0

/** One account per host process; the runtime advertises the capability only once installed. */
export function installMantaServerSignIn(server: MantaServerSignInSource | null): void {
  generation += 1
  resolvedInstance?.dispose()
  resolvedInstance = typeof server === 'function' ? null : server
  installedSource = server
  loadingPromise = null
}

export function getMantaServerSignIn(): MantaServerSignIn | null {
  return resolvedInstance
}

export function resolveMantaServerSignIn(): Promise<MantaServerSignIn | null> {
  if (resolvedInstance) {
    return Promise.resolve(resolvedInstance)
  }
  const source = installedSource
  if (!source) {
    return Promise.resolve(null)
  }
  if (typeof source !== 'function') {
    resolvedInstance = source
    return Promise.resolve(source)
  }
  if (!loadingPromise) {
    const loadGeneration = generation
    const loading = source()
      .then((instance) => {
        if (generation !== loadGeneration) {
          instance.dispose()
          return resolvedInstance
        }
        resolvedInstance = instance
        return instance
      })
      .catch((error) => {
        if (loadingPromise === loading) {
          loadingPromise = null
        }
        throw error
      })
    loadingPromise = loading
  }
  return loadingPromise
}

export function hasMantaServerSignInInstalled(): boolean {
  return installedSource !== null
}

/** Only a host that installed its account sign-in can be signed in by a client. */
export function mantaAccountRuntimeCapabilities(): string[] {
  return installedSource
    ? [
        MANTA_ACCOUNT_SERVER_SIGN_IN_RUNTIME_CAPABILITY,
        MANTA_ACCOUNT_APPROVE_IN_BROWSER_RUNTIME_CAPABILITY
      ]
    : []
}
