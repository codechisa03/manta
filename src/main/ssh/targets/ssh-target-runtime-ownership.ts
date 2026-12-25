import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { RUNTIME_OWNED_SSH_TARGET_ID_PREFIX } from '../../../shared/execution-host/execution-host'
export { allowsDirectSshRelay } from '../../../shared/remote-runtime/ssh/managed-mantad-ssh-owner'

export function getRuntimeOwnedSshTargetId(runtimeId: string): string {
  return `${RUNTIME_OWNED_SSH_TARGET_ID_PREFIX}${runtimeId}`
}

/** Any target Manta created as an implementation detail; hidden from SSH-host surfaces. */
export function isRuntimeOwnedSshTarget(target: SshTarget): boolean {
  return target.owner !== undefined
}

/** A host serving (or being set up for) a managed Manta server: visible, but never a direct relay. */
export function isManagedMantadSshTarget(target: SshTarget): boolean {
  return target.mantadFence !== undefined || target.mantadProvisioning !== undefined
}
