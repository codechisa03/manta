import type { SshTarget, SshTargetOwner } from './ssh-types'

/** The runtime id phase-3 builds wrote into `owner` before the fence moved to `mantadFence`. */
const LEGACY_MANAGED_MANTAD_RUNTIME_ID_PREFIX = 'managed-mantad:'

/** The managed Manta server this host serves, or null for a direct SSH host. */
export function getManagedMantadFenceEnvironmentId(
  target: Pick<SshTarget, 'mantadFence'> | undefined
): string | null {
  return target?.mantadFence?.environmentId || null
}

/** Managed hosts cannot serve direct relays unless older retained projects still require their previous relay. */
export function allowsDirectSshRelay(
  target: Pick<SshTarget, 'mantadFence' | 'mantadProvisioning'>
): boolean {
  if (target.mantadProvisioning) {
    return false
  }
  return !target.mantadFence || Boolean(target.mantadFence.sourceChangedAt)
}

/** Every server id a managed-host claim names: its fence and any unfinished setup. */
export function getManagedMantadClaimEnvironmentIds(
  target: Pick<SshTarget, 'mantadFence' | 'mantadProvisioning'>
): string[] {
  return [target.mantadFence?.environmentId, target.mantadProvisioning?.requestId].filter(
    (id): id is string => id !== undefined
  )
}

/** Reads a legacy `owner` fence, only to migrate it to `mantadFence` on load. */
export function getLegacyManagedMantadOwnerEnvironmentId(
  owner: SshTargetOwner | undefined
): string | null {
  if (!owner?.runtimeId.startsWith(LEGACY_MANAGED_MANTAD_RUNTIME_ID_PREFIX)) {
    return null
  }
  return owner.runtimeId.slice(LEGACY_MANAGED_MANTAD_RUNTIME_ID_PREFIX.length) || null
}

export function isEphemeralRuntimeSshOwner(owner: SshTargetOwner | undefined): boolean {
  return (
    owner?.type === 'on-demand-runtime' && getLegacyManagedMantadOwnerEnvironmentId(owner) === null
  )
}

/** Every VM a recipe makes shares its label, so the runtime id keeps their server names unique. */
export function managedMantadServerName(target: Pick<SshTarget, 'label' | 'owner'>): string {
  const runtimeId = isEphemeralRuntimeSshOwner(target.owner) ? target.owner?.runtimeId : undefined
  return runtimeId ? `${target.label} VM ${runtimeId.slice(-8)}` : target.label
}

/** Refusal for a new desktop automation on a host whose managed Manta server owns its automations. */
export function moveProjectToManagedHostFirst(host: string): string {
  return `Move this project to ${host} first.`
}
