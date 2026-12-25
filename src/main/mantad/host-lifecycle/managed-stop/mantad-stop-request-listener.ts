// Consume slot stop files; retain validated instance-bound requests as evidence until exit is proven.
import { unlinkSync, watch, type FSWatcher } from 'node:fs'
import { access, constants } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  MANTAD_STOP_REQUEST_FILENAME,
  type MantadManagedStopContext,
  type MantadManagedStopRequest
} from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'
import {
  mantadManagedStopRequestPath,
  validateMantadManagedStopRequest
} from './mantad-managed-stop-request'
import { claimMantadManagedStopDecision } from './mantad-managed-stop-decision'
import { cancelMantadManagedStop } from './mantad-managed-stop-cancellation'
import {
  holdMantadTerminalAdmissionUntilExit,
  ownsMantadStopAdmissionFence
} from './mantad-stop-terminal-admission'
import { watchedDirectoryDeletionCheck } from '../../../../shared/file-watch/windows-deleted-directory-watch'
import { errorMessage } from '../../../../shared/errors/error-message'
import { MANTAD_MANAGED_STOP_PREPARE_DEADLINE_MS } from './mantad-stop-deadlines'
import { runBoundedMantadStopPrepare } from './mantad-bounded-stop-prepare'
import { hasErrorCode, isFileMissing } from '../../../../shared/errors/errno-code'

export type MantadStopRequestListener = { close(): void }

const DEFAULT_POLL_INTERVAL_MS = 1_000

function listenForRequest<T>(
  requestPath: string,
  consume: (path: string) => T | null,
  onRequest: (request: T) => void,
  pollIntervalMs: number
): MantadStopRequestListener {
  let closed = false
  let lastFailure: string | null = null
  const check = (): void => {
    if (closed) {
      return
    }
    let request: T | null
    try {
      request = consume(requestPath)
    } catch (error) {
      if (!isFileMissing(error)) {
        const failure = errorMessage(error)
        if (failure !== lastFailure) {
          lastFailure = failure
          console.error(`[mantad] refused stop request at ${requestPath}:`, error)
        }
      }
      return
    }
    if (request === null) {
      return
    }
    closed = true
    stop()
    onRequest(request)
  }
  const isDirectoryDeleted = watchedDirectoryDeletionCheck(dirname(requestPath))
  let watcher: FSWatcher | null = null
  try {
    watcher = watch(dirname(requestPath), (event, changed) => {
      if (isDirectoryDeleted(event, changed)) {
        // Closing ends libuv's re-arm loop; polling still delivers requests.
        watcher?.close()
        return
      }
      if (!changed || basename(String(changed)) === basename(requestPath)) {
        check()
      }
    })
    watcher.on('error', (error) => console.error('[mantad] stop-request watcher failed:', error))
    watcher.unref()
  } catch (error) {
    // Polling still delivers requests when filesystem watching fails.
    console.error('[mantad] stop-request watcher could not start:', error)
  }
  const poll = setInterval(check, pollIntervalMs)
  poll.unref()
  const stop = (): void => {
    watcher?.close()
    clearInterval(poll)
  }
  check()
  return {
    close: () => {
      closed = true
      stop()
    }
  }
}

export function installMantadStopRequestListeners(
  onRequest: (managedStop?: MantadManagedStopRequest) => void,
  options: {
    installRoot: string
    managedStop?: MantadManagedStopContext
    /** Optional bounded preparation before onRequest; callers may instead prepare inside shutdown. */
    beforeManagedStop?: (request: MantadManagedStopRequest, signal: AbortSignal) => Promise<void>
    prepareDeadlineMs?: number
    pollIntervalMs?: number
  }
): MantadStopRequestListener {
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const prepareDeadlineMs = Math.max(
    0,
    options.prepareDeadlineMs ?? MANTAD_MANAGED_STOP_PREPARE_DEADLINE_MS
  )
  // Initial checks can close listeners synchronously before setup returns.
  let closed = false
  const listeners: MantadStopRequestListener[] = []
  const close = (): void => {
    closed = true
    for (const listener of listeners) {
      listener.close()
    }
  }
  void access(options.installRoot, constants.W_OK).then(
    () => {
      if (closed) {
        return
      }
      listeners.push(
        listenForRequest(
          join(options.installRoot, MANTAD_STOP_REQUEST_FILENAME),
          (path) => {
            try {
              unlinkSync(path)
              return true
            } catch (error) {
              if (hasErrorCode(error, 'EACCES') || hasErrorCode(error, 'EROFS')) {
                return null
              }
              throw error
            }
          },
          () => {
            close()
            onRequest()
          },
          pollIntervalMs
        )
      )
    },
    () => {
      // Read-only or inaccessible install root cannot receive slot stop files.
    }
  )
  const managedStop = options.managedStop
  if (managedStop) {
    const prepare = options.beforeManagedStop
    listeners.push(
      listenForRequest(
        mantadManagedStopRequestPath(managedStop.instance),
        (path) => {
          const request = validateMantadManagedStopRequest(managedStop, path)
          const decision = claimMantadManagedStopDecision(request, 'dispatched', () =>
            ownsMantadStopAdmissionFence(request)
          )
          if (decision !== 'dispatched') {
            cancelMantadManagedStop(request, decision)
            if (decision === 'canceled') {
              throw new Error('mantad_managed_stop_canceled')
            }
            return null
          }
          if (request.admissionDeadline !== undefined) {
            holdMantadTerminalAdmissionUntilExit()
          }
          return request
        },
        (request) => {
          close()
          if (!prepare) {
            onRequest(request)
            return
          }
          void runBoundedMantadStopPrepare(
            (signal) => prepare(request, signal),
            prepareDeadlineMs,
            `[mantad] managed stop preparation exceeded ${prepareDeadlineMs}ms — continuing shutdown`
          ).finally(() => onRequest(request))
        },
        pollIntervalMs
      )
    )
  }
  return { close }
}
