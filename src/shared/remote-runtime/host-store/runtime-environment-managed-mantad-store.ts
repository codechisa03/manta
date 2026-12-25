import type * as core from './runtime-environment-managed-mantad-operations'
import { submitEnvironmentStoreCommand } from './runtime-environment-store-worker-client'

export async function addManagedMantadEnvironment(
  ...args: Parameters<typeof core.addManagedMantadEnvironment>
): Promise<ReturnType<typeof core.addManagedMantadEnvironment>> {
  const reply = await submitEnvironmentStoreCommand({
    operation: 'addManagedMantadEnvironment',
    args
  })
  if (reply.operation !== 'addManagedMantadEnvironment') {
    throw new Error('Unexpected environment store response')
  }
  return reply.value
}

export async function removeManagedMantadEnvironment(
  ...args: Parameters<typeof core.removeManagedMantadEnvironment>
): Promise<ReturnType<typeof core.removeManagedMantadEnvironment>> {
  const reply = await submitEnvironmentStoreCommand({
    operation: 'removeManagedMantadEnvironment',
    args
  })
  if (reply.operation !== 'removeManagedMantadEnvironment') {
    throw new Error('Unexpected environment store response')
  }
  return reply.value
}

export async function refreshManagedMantadPairing(
  ...args: Parameters<typeof core.refreshManagedMantadPairing>
): Promise<ReturnType<typeof core.refreshManagedMantadPairing>> {
  const reply = await submitEnvironmentStoreCommand({
    operation: 'refreshManagedMantadPairing',
    args
  })
  if (reply.operation !== 'refreshManagedMantadPairing') {
    throw new Error('Unexpected environment store response')
  }
  return reply.value
}

export async function moveManagedMantadLocalPort(
  ...args: Parameters<typeof core.moveManagedMantadLocalPort>
): Promise<ReturnType<typeof core.moveManagedMantadLocalPort>> {
  const reply = await submitEnvironmentStoreCommand({
    operation: 'moveManagedMantadLocalPort',
    args
  })
  if (reply.operation !== 'moveManagedMantadLocalPort') {
    throw new Error('Unexpected environment store response')
  }
  return reply.value
}

export async function recordManagedMantadMigration(
  ...args: Parameters<typeof core.recordManagedMantadMigration>
): Promise<ReturnType<typeof core.recordManagedMantadMigration>> {
  const reply = await submitEnvironmentStoreCommand({
    operation: 'recordManagedMantadMigration',
    args
  })
  if (reply.operation !== 'recordManagedMantadMigration') {
    throw new Error('Unexpected environment store response')
  }
  return reply.value
}
