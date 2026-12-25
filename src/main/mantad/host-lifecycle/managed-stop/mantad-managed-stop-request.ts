import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { readNodeFileSyncWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import {
  MANTAD_MANAGED_STOP_REQUEST_MAX_BYTES,
  MANTAD_MANAGED_STOP_REQUEST_PREFIX,
  MantadManagedStopRequestSchema,
  type MantadManagedStopContext,
  type MantadManagedStopInstance,
  type MantadManagedStopRequest
} from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'
import {
  readMantadInstanceLockRecord,
  type MantadLockRecord
} from '../../instance-lock/mantad-instance-lock-record'

/** Nonce-scoped paths prevent requests from addressing a previous instance. */
export function mantadManagedStopRequestPath(instance: MantadManagedStopInstance): string {
  const digest = createHash('sha256').update(instance.nonce).digest('hex')
  return join(dirname(instance.lockPath), `${MANTAD_MANAGED_STOP_REQUEST_PREFIX}.${digest}`)
}

export function readMantadManagedStopRequest(path: string): MantadManagedStopRequest {
  if (!lstatSync(path).isFile()) {
    throw new Error('mantad_managed_stop_request_not_regular_file')
  }
  const { buffer } = readNodeFileSyncWithinLimit(path, MANTAD_MANAGED_STOP_REQUEST_MAX_BYTES)
  return MantadManagedStopRequestSchema.parse(JSON.parse(buffer.toString('utf8')))
}

function sameMantadManagedStopInstance(
  left: MantadManagedStopInstance,
  right: Pick<MantadManagedStopInstance, 'pid' | 'startedAtMs' | 'nonce'>
): boolean {
  return (
    left.pid === right.pid && left.startedAtMs === right.startedAtMs && left.nonce === right.nonce
  )
}

export function mantadInstanceLockNames(instance: MantadManagedStopInstance): boolean {
  return readMantadInstanceLockNaming(instance) !== null
}

export function readMantadInstanceLockNaming(
  instance: MantadManagedStopInstance
): MantadLockRecord | null {
  if (!lstatSync(instance.lockPath).isFile()) {
    return null
  }
  const record = readMantadInstanceLockRecord(instance.lockPath)
  return record !== null && sameMantadManagedStopInstance(instance, record) ? record : null
}

export function validateMantadManagedStopRequest(
  context: MantadManagedStopContext,
  requestPath: string
): MantadManagedStopRequest {
  const request = readMantadManagedStopRequest(requestPath)
  if (
    request.version !== context.version ||
    request.runtimeId !== context.runtimeId ||
    // Windows clients and servers may use different separators for the same lock.
    resolve(request.instance.lockPath) !== resolve(context.instance.lockPath) ||
    !sameMantadManagedStopInstance(request.instance, context.instance)
  ) {
    throw new Error('mantad_managed_stop_request_identity_mismatch')
  }
  if (!mantadInstanceLockNames(context.instance)) {
    throw new Error('mantad_managed_stop_instance_lock_changed')
  }
  return request
}
