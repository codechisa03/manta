import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { MantadManagedServing } from './mantad-managed-serving'

// Kept apart from mantad-managed-serving so boot can install it without loading the managed stack.
export type ManagedMantadStartListener = {
  starting: (target: SshTarget) => void
  /** Unverifiable results include the reason and log tail. */
  settled: (target: SshTarget, environmentId: string, serving: MantadManagedServing) => void
}

let startListener: ManagedMantadStartListener | null = null

export function setManagedMantadStartListener(listener: ManagedMantadStartListener | null): void {
  startListener = listener
}

export function getManagedMantadStartListener(): ManagedMantadStartListener | null {
  return startListener
}
