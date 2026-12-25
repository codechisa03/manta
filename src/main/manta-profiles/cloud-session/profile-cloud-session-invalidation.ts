import { errorMessage } from '../../../shared/errors/error-message'

type MantaCloudSessionInvalidationListener = () => void

const listeners = new Set<MantaCloudSessionInvalidationListener>()

/** Auth-failure invalidation only; explicit sign-out returns fresh status directly. */
export function onMantaCloudSessionInvalidated(
  listener: MantaCloudSessionInvalidationListener
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function emitMantaCloudSessionInvalidated(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch (error) {
      console.warn(
        '[manta-profiles] Cloud session invalidation listener failed:',
        errorMessage(error)
      )
    }
  }
}
