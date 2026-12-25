// Readiness and instance-lock records must agree before the slot's own build requests a stop.
import { randomUUID } from 'node:crypto'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  selectMantadSlotEntryCommand,
  selectMantadSlotRuntimeCommand
} from '../install/mantad-remote-runtime'
import { readWindowsMantadSlotEntry } from '../install/mantad-remote-launch-windows'
import {
  parseMantadReadinessWaitOutput,
  readMantadReadinessNowCommand
} from '../install/mantad-remote-readiness-wait'
import { execMantadRemote } from '../install/mantad-remote-runtime-control'
import { readBoundedMantadRemoteRecord } from '../install/mantad-remote-record-file'
import { mantadSlotDir, type MantadSlotOptions } from '../activation/mantad-recovery-slot'
import { isWindowsRemoteHost, joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import {
  mantadWindowsNodeCommandLine,
  mantadWindowsSlotOpCommand,
  readMantadWindowsEncodedAnswer
} from '../install/mantad-remote-windows-node'
import { MANTAD_WINDOWS_RUNTIME_MARKER } from '../host-state/mantad-windows-host-script'
import { MANTAD_LOCK_FILE_NAME } from '../../mantad/instance-lock/mantad-instance-lock'
import { parseMantadInstanceLockRecord } from '../../mantad/instance-lock/mantad-instance-lock-record'
import {
  MANTAD_CANCEL_MANAGED_STOP_FLAG,
  MANTAD_COMPLETE_MANAGED_STOP_FLAG,
  MANTAD_MANAGED_STOP_REQUEST_FILE_FLAG,
  MANTAD_STOP_REQUESTS_CAPABILITY,
  MantadManagedStopCancellationSchema,
  MantadManagedStopCompletionSchema,
  type MantadManagedStopCancellation,
  type MantadManagedStopCompletion,
  type MantadManagedStopContext,
  type MantadManagedStopRequest
} from '../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'

const LOCK_RECORD_MAX_BYTES = 64 * 1024

export class MantadManagedStopDispatchExpiredError extends Error {
  constructor() {
    super('The admission fence went stale before the stop could be sent. Mantad keeps serving.')
  }
}

export function createMantadManagedStopRequest(
  context: MantadManagedStopContext,
  transactionId: string,
  admissionDeadline?: number
): MantadManagedStopRequest {
  const request = { ...context, transactionId, retireIdleDaemon: true as const }
  return admissionDeadline === undefined
    ? { ...request, schemaVersion: 1 }
    : { ...request, schemaVersion: 2, admissionDeadline }
}

export type MantadManagedStopTarget =
  | { state: 'ready'; context: MantadManagedStopContext; fencedManagedStop: boolean }
  | { state: 'refused'; verdict: 'unverifiable'; code: string; reason: string }

function refused(code: string, reason: string): MantadManagedStopTarget {
  return { state: 'refused', verdict: 'unverifiable', code, reason }
}

export async function readRemoteMantadManagedStopTarget(
  options: MantadSlotOptions,
  version: string
): Promise<MantadManagedStopTarget> {
  const slotDir = mantadSlotDir(options, version)
  const readiness = parseMantadReadinessWaitOutput(
    options.host,
    await execMantadRemote(options, readMantadReadinessNowCommand(options.host, slotDir))
  )
  if (readiness.state !== 'ready' || !readiness.readiness.health) {
    return refused(
      'mantad_managed_stop_readiness_unverifiable',
      `mantad ${version} has no readable readiness record, so the running instance is unknown.`
    )
  }
  const { health, runtimeId } = readiness.readiness
  if (health.stopRequests !== MANTAD_STOP_REQUESTS_CAPABILITY) {
    return refused(
      'mantad_managed_stop_unsupported',
      `mantad ${version} predates managed stop requests; it can only be stopped by signal.`
    )
  }
  const lockPath = joinRemotePath(options.host, options.userDataDir, MANTAD_LOCK_FILE_NAME)
  const lockRead = await readBoundedMantadRemoteRecord(options, lockPath, LOCK_RECORD_MAX_BYTES)
  const lock = lockRead.state === 'present' ? parseMantadInstanceLockRecord(lockRead.raw) : null
  if (!lock || lock.pid !== health.pid || !runtimeId) {
    return refused(
      'mantad_managed_stop_instance_unverifiable',
      `The instance lock does not name the mantad ${version} that published readiness.`
    )
  }
  return {
    state: 'ready',
    fencedManagedStop: health.fencedManagedStop === true,
    context: {
      version,
      runtimeId,
      instance: {
        pid: lock.pid,
        startedAtMs: lock.startedAtMs,
        // Newer slots use boot/start ticks to avoid wall-clock drift; older readers drop them.
        ...(lock.linuxStartTicks && lock.bootId
          ? { linuxStartTicks: lock.linuxStartTicks, bootId: lock.bootId }
          : {}),
        nonce: lock.nonce,
        lockPath
      }
    }
  }
}

export async function completeRemoteMantadManagedStop(
  options: MantadSlotOptions,
  request: MantadManagedStopRequest,
  stillFenced?: () => boolean
): Promise<MantadManagedStopCompletion> {
  const beforeDispatch =
    stillFenced &&
    (() => {
      if (!stillFenced()) {
        throw new MantadManagedStopDispatchExpiredError()
      }
    })
  return MantadManagedStopCompletionSchema.parse(
    await runSlotCommand(options, request, MANTAD_COMPLETE_MANAGED_STOP_FLAG, beforeDispatch)
  )
}

export async function cancelRemoteMantadManagedStop(
  options: MantadSlotOptions,
  request: MantadManagedStopRequest
): Promise<MantadManagedStopCancellation> {
  return MantadManagedStopCancellationSchema.parse(
    await runSlotCommand(options, request, MANTAD_CANCEL_MANAGED_STOP_FLAG)
  )
}

// The slot's own build owns its stop-request format.
async function runSlotCommand(
  options: MantadSlotOptions,
  request: MantadManagedStopRequest,
  flag: string,
  beforeDispatch?: () => void
): Promise<unknown> {
  const slotDir = mantadSlotDir(options, request.version)
  const output = isWindowsRemoteHost(options.host)
    ? await runWindowsSlotCommand(options, slotDir, request, flag, beforeDispatch)
    : await execMantadRemote(
        options,
        `${selectMantadSlotRuntimeCommand(options.host, slotDir, options.nodePath)} && ` +
          `${selectMantadSlotEntryCommand(options.host, slotDir)}; ` +
          `unset BUN_BE_BUN BUN_OPTIONS; ` +
          `"$mantad_runtime" \${mantad_entry:+"$mantad_entry"} ${flag} ${quotePosixShell(JSON.stringify(request))}`,
        options.signal,
        beforeDispatch
      )
  const line = output
    .trim()
    .split('\n')
    .findLast((candidate) => candidate.trim().startsWith('{'))
  if (!line) {
    throw new Error('mantad managed stop command returned no verifiable answer')
  }
  const parsed: unknown = JSON.parse(line)
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('mantad managed stop command returned no verifiable answer')
  }
  if (!('transactionId' in parsed) || parsed.transactionId !== request.transactionId) {
    throw new Error('mantad managed stop command answered another transaction')
  }
  if (
    request.schemaVersion === 2 &&
    (!('schemaVersion' in parsed) ||
      parsed.schemaVersion !== 2 ||
      !('admissionDeadline' in parsed) ||
      parsed.admissionDeadline !== request.admissionDeadline)
  ) {
    throw new Error('mantad managed stop command did not confirm the admission deadline')
  }
  if (
    request.schemaVersion === 2 &&
    flag === MANTAD_CANCEL_MANAGED_STOP_FLAG &&
    (!('outcome' in parsed) || (parsed.outcome !== 'canceled' && parsed.outcome !== 'dispatched'))
  ) {
    throw new Error('mantad managed stop command did not confirm the stop decision')
  }
  return parsed
}

// Stage JSON on Windows to avoid two command-line quoting layers.
async function runWindowsSlotCommand(
  options: MantadSlotOptions,
  slotDir: string,
  request: MantadManagedStopRequest,
  flag: string,
  beforeDispatch?: () => void
): Promise<string> {
  const slotAnswer = await execMantadRemote(
    options,
    mantadWindowsSlotOpCommand(options.host, slotDir, 'slot-runtime', [slotDir])
  )
  const runtime = readMantadWindowsEncodedAnswer(slotAnswer, MANTAD_WINDOWS_RUNTIME_MARKER)
  if (!runtime) {
    throw new Error('The Windows host did not name the runtime this mantad slot needs.')
  }
  const entry = readWindowsMantadSlotEntry(slotAnswer, options.host, slotDir)
  const staged = joinRemotePath(options.host, slotDir, `.mantad-stop-command-${randomUUID()}.json`)
  let removeStaged = true
  try {
    await options.conn.writeFile(staged, JSON.stringify(request), {
      hostPlatform: options.host,
      signal: options.signal
    })
    return await execMantadRemote(
      options,
      mantadWindowsNodeCommandLine(runtime, [
        ...(entry ? [entry] : []),
        flag,
        MANTAD_MANAGED_STOP_REQUEST_FILE_FLAG,
        staged
      ]),
      options.signal,
      beforeDispatch
    )
  } catch (error) {
    // Unconfirmed commands may still be reading the staged request.
    removeStaged = !isUnconfirmedSshCommandTermination(error)
    throw error
  } finally {
    if (removeStaged) {
      await execMantadRemote(
        options,
        mantadWindowsSlotOpCommand(options.host, slotDir, 'remove-file', [staged])
      ).catch(() => {})
    }
  }
}
