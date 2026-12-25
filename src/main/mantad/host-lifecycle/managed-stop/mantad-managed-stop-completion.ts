// Request shutdown without signaling; only kernel identity, owner change or PID absence proves exit.
import { setTimeout as delay } from 'node:timers/promises'
import { writeDurableSecureJsonFile } from '../../../../shared/secure-storage/secure-file'
import {
  MantadManagedStopRequestSchema,
  mantadManagedStopRequestKey,
  type MantadManagedStopInstance,
  type MantadManagedStopRequest,
  type MantadManagedStopVerdict
} from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'
import {
  compareMantadProcessIdentity,
  recordedMantadProcessIncarnation,
  type MantadProcessIdentityReaders,
  type MantadRecordedIdentity
} from '../../instance-lock/mantad-process-start-time'
import { getPsProcessIdentityAsync } from '../../../daemon/endpoint/identity/daemon-process-identity-query'
import { inspectProcessSignal } from '../../../daemon/endpoint/identity/daemon-process-inspection'
import {
  persistMantadCompletedStopReceipt,
  pollMantadStopDecision
} from './mantad-completed-stop-receipt'
import { readMantadManagedStopDecision } from './mantad-managed-stop-decision'
import { withdrawMantadManagedStopRequest } from './mantad-managed-stop-cancellation'
import {
  mantadInstanceLockNames,
  mantadManagedStopRequestPath,
  readMantadInstanceLockNaming,
  readMantadManagedStopRequest
} from './mantad-managed-stop-request'
import {
  MANTAD_STOP_COMPLETION_POLL_ATTEMPTS,
  MANTAD_STOP_COMPLETION_POLL_MS
} from './mantad-stop-deadlines'
import { isFileMissing } from '../../../../shared/errors/errno-code'

type MantadProcessProbe = (pid: number) => 'alive' | 'missing' | 'unverifiable'

export type MantadManagedStopCompletionOptions = MantadProcessIdentityReaders & {
  probeProcess?: MantadProcessProbe
  sleep?: () => Promise<void>
  attempts?: number
  now?: () => Date
}

function defaultProbe(pid: number): ReturnType<MantadProcessProbe> {
  const signal = inspectProcessSignal(pid)
  // EPERM proves some process holds the PID; it cannot prove ours exited.
  return signal === 'occupied' ? 'alive' : signal === 'missing' ? 'missing' : 'unverifiable'
}

async function observeInstance(
  instance: MantadManagedStopInstance,
  recorded: MantadRecordedIdentity,
  options: MantadManagedStopCompletionOptions
): Promise<MantadManagedStopVerdict> {
  const probe = (options.probeProcess ?? defaultProbe)(instance.pid)
  if (probe !== 'alive') {
    return probe === 'missing' ? 'exited' : 'unverifiable'
  }
  // macOS reads start time by forking setuid ps: run it async so polls never block this loop.
  // Linux procfs, Windows kernel reads and recorded incarnations stay with the sync readers.
  const startedAtMs =
    process.platform !== 'darwin' ||
    options.startedAtMs ||
    recordedMantadProcessIncarnation(recorded)
      ? undefined
      : ((await getPsProcessIdentityAsync(instance.pid))?.startedAtMs ?? null)
  // Wall-clock drift alone cannot prove PID reuse.
  const identity = compareMantadProcessIdentity(
    instance.pid,
    recorded,
    startedAtMs === undefined ? options : { ...options, startedAtMs: () => startedAtMs }
  )
  return identity === 'differs' ? 'exited' : identity === 'unproven' ? 'unverifiable' : 'live'
}

/** Recover incarnation data from the lock for older clients that omit it. */
function recordedIdentity(instance: MantadManagedStopInstance): MantadRecordedIdentity {
  if (recordedMantadProcessIncarnation(instance)) {
    return instance
  }
  let record: MantadRecordedIdentity | null = null
  try {
    record = readMantadInstanceLockNaming(instance)
  } catch {
    return instance
  }
  if (!record) {
    return instance
  }
  return { ...instance, ...recordedMantadProcessIncarnation(record), identity: record.identity }
}

export async function completeMantadManagedStop(
  input: MantadManagedStopRequest,
  options: MantadManagedStopCompletionOptions = {}
): Promise<MantadManagedStopVerdict> {
  const request = MantadManagedStopRequestSchema.parse(input)
  const attempts = options.attempts ?? MANTAD_STOP_COMPLETION_POLL_ATTEMPTS
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 240) {
    throw new Error('mantad_managed_stop_invalid_attempts')
  }
  const completed = (): 'exited' => {
    persistMantadCompletedStopReceipt(request, (options.now ?? (() => new Date()))())
    return 'exited'
  }
  const recorded = recordedIdentity(request.instance)
  let verdict = await observeInstance(request.instance, recorded, options)
  if (verdict !== 'live') {
    return verdict === 'exited' ? completed() : verdict
  }
  if (!lockStillNamesInstance(request.instance)) {
    // A live process that relinquished its lock is no longer ours to address.
    return 'unverifiable'
  }
  if (readMantadManagedStopDecision(request) === 'canceled') {
    return 'live'
  }
  const requestPath = mantadManagedStopRequestPath(request.instance)
  if (!existingRequestMatches(requestPath, request)) {
    return 'unverifiable'
  }
  if (!writeDurableSecureJsonFile(requestPath, request)) {
    throw new Error('mantad_managed_stop_request_permissions_unconfirmed')
  }
  // A cancel between the first check and write had no request file to remove.
  let decision = readMantadManagedStopDecision(request)
  if (decision === 'canceled') {
    withdrawMantadManagedStopRequest(request)
    return 'live'
  }
  for (let attempt = 0; attempt < attempts; attempt++) {
    await (options.sleep ?? (() => delay(MANTAD_STOP_COMPLETION_POLL_MS)))()
    verdict = await observeInstance(request.instance, recorded, options)
    if (verdict !== 'live') {
      return verdict === 'exited' ? completed() : verdict
    }
    // A refused stop leaves the server alive. Let the desktop reopen sends immediately.
    decision ??= await pollMantadStopDecision(request)
    if (decision === 'canceled') {
      return 'live'
    }
  }
  return 'live'
}

function lockStillNamesInstance(instance: MantadManagedStopInstance): boolean {
  try {
    return mantadInstanceLockNames(instance)
  } catch {
    return false
  }
}

function existingRequestMatches(path: string, request: MantadManagedStopRequest): boolean {
  try {
    return (
      mantadManagedStopRequestKey(readMantadManagedStopRequest(path)) ===
      mantadManagedStopRequestKey(request)
    )
  } catch (error) {
    return isFileMissing(error)
  }
}
