import type {
  AiVaultScanIssue,
  AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultScanIssueText } from '../../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import { errorMessage } from '../../../../shared/errors/error-message'
import { locateForeignSqliteReaderEntry } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-entry-path'
import {
  recordLongJournalReadSnapshot,
  type JournalReadSnapshotOwner
} from '../../../native-chat/agent-session-journal/sql-reader/journal-read-snapshot-span'
import { WorkerThreadRequestQueue } from '../../../worker-threads/worker-thread-request-queue'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import type { WorkerThreadFactory } from '../../../worker-threads/worker-thread-transport'
import { asRecord } from '../../parsing/session-record-fields'
import { parseOpenCodeSqliteCaptureValue } from '../opencode/reader-transport/session-scanner-opencode-sqlite-worker-response'
import type {
  MantaJournalCaptureResume,
  MantaJournalCaptureValue,
  MantaJournalDiscoveryRow,
  MantaJournalSqliteRequest,
  MantaJournalSqliteResponse
} from './manta-journal-sqlite-protocol'

const DISCOVER_TIMEOUT_MS = 30_000
const PARSE_TIMEOUT_MS = 15_000
const CAPTURE_TIMEOUT_MS = 30_000
const IDLE_TEARDOWN_MS = 30_000
const MAX_CONSECUTIVE_DEATHS = 3

class MantaJournalWorkerUnavailableError extends Error {}

export class MantaJournalSqliteWorkerClient {
  private readonly requests: WorkerThreadRequestQueue<
    MantaJournalSqliteRequest,
    MantaJournalSqliteResponse
  >

  constructor(options: {
    workerFactory: WorkerThreadFactory
    log?: (message: string) => void
    idleTeardownMs?: number
  }) {
    const log = options.log ?? ((message: string) => console.warn(message))
    this.requests = new WorkerThreadRequestQueue({
      factory: options.workerFactory,
      idleTeardownMs: options.idleTeardownMs ?? IDLE_TEARDOWN_MS,
      queueCap: {
        maxQueuedCalls: 64,
        describeFull: () => 'Manta journal SQLite reader queue is full.'
      },
      maxConsecutiveDeaths: MAX_CONSECUTIVE_DEATHS,
      createUnavailableError: (message) => new MantaJournalWorkerUnavailableError(message),
      describeTimeout: (ms) => `Manta journal SQLite worker timed out after ${ms}ms`,
      describeExit: (code) => `Manta journal SQLite worker exited with code ${code}`,
      describeCrashLoop: (lastError) =>
        `Manta journal SQLite worker crashed repeatedly; skipping remaining sessions (${lastError})`,
      onUnavailable: (err) =>
        log(
          `Manta journal SQLite worker unavailable; skipping journal history. ${errorMessage(err)}`
        )
    })
  }

  async discover(args: {
    dbPath: string
    folderWorkspacePathsById?: Readonly<Record<string, string>>
    issues: AiVaultScanIssue[]
    signal?: AbortSignal
  }): Promise<MantaJournalDiscoveryRow[]> {
    try {
      const response = await this.dispatch(
        (id) => ({
          id,
          kind: 'mantaJournalDiscover',
          dbPath: args.dbPath,
          ...(args.folderWorkspacePathsById
            ? { folderWorkspacePathsById: args.folderWorkspacePathsById }
            : {})
        }),
        DISCOVER_TIMEOUT_MS,
        args.signal
      )
      if (response.kind !== 'mantaJournalDiscover') {
        throw new Error('Unexpected Manta journal discover response.')
      }
      args.issues.push(...response.value.issues)
      return response.value.rows
    } catch (err) {
      if (args.signal?.aborted) {
        throw err
      }
      args.issues.push({
        agent: 'devin',
        kind: 'scope',
        path: args.dbPath,
        ...(err instanceof MantaJournalWorkerUnavailableError
          ? aiVaultScanIssueText('mantaJournalScannerUnavailable')
          : aiVaultScanIssueText('mantaJournalScanIncomplete', { detail: errorMessage(err) }))
      })
      return []
    }
  }

  async parse(args: {
    dbPath: string
    mantaSessionId: string
    platform: NodeJS.Platform
    fullFirstUserPrompt?: boolean
    folderWorkspacePathsById?: Readonly<Record<string, string>>
    signal?: AbortSignal
  }): Promise<AiVaultSession | null> {
    const response = await this.dispatch(
      (id) => ({
        id,
        kind: 'mantaJournalParse',
        dbPath: args.dbPath,
        mantaSessionId: args.mantaSessionId,
        platform: args.platform,
        ...(args.fullFirstUserPrompt ? { fullFirstUserPrompt: true } : {}),
        ...(args.folderWorkspacePathsById
          ? { folderWorkspacePathsById: args.folderWorkspacePathsById }
          : {})
      }),
      PARSE_TIMEOUT_MS,
      args.signal
    )
    if (response.kind !== 'mantaJournalParse') {
      throw new Error('Unexpected Manta journal parse response.')
    }
    return response.value
  }

  async capture(args: {
    dbPath: string
    mantaSessionId: string
    platform: NodeJS.Platform
    folderWorkspacePathsById?: Readonly<Record<string, string>>
    resume?: MantaJournalCaptureResume
    signal?: AbortSignal
  }): Promise<MantaJournalCaptureValue> {
    const response = await this.dispatch(
      (id) => ({
        id,
        kind: 'mantaJournalCapture',
        dbPath: args.dbPath,
        mantaSessionId: args.mantaSessionId,
        platform: args.platform,
        ...(args.folderWorkspacePathsById
          ? { folderWorkspacePathsById: args.folderWorkspacePathsById }
          : {}),
        ...(args.resume ? { resume: args.resume } : {})
      }),
      CAPTURE_TIMEOUT_MS,
      args.signal
    )
    if (response.kind !== 'mantaJournalCapture') {
      throw new Error('Unexpected Manta journal capture response.')
    }
    return parseMantaJournalCaptureValue(response.value)
  }

  dispose(): void {
    this.requests.dispose()
  }

  private async dispatch(
    buildRequest: (id: number) => MantaJournalSqliteRequest,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<Extract<MantaJournalSqliteResponse, { ok: true }>> {
    let requestKind: MantaJournalSqliteRequest['kind'] = 'mantaJournalDiscover'
    const response = await this.requests.dispatch(
      (id) => {
        const request = buildRequest(id)
        requestKind = request.kind
        return request
      },
      timeoutMs,
      signal
    )
    if (response.maxSnapshotMs !== undefined) {
      const owner: JournalReadSnapshotOwner =
        requestKind === 'mantaJournalDiscover'
          ? 'ai-vault-discover'
          : requestKind === 'mantaJournalParse'
            ? 'ai-vault-parse'
            : 'ai-vault-capture'
      recordLongJournalReadSnapshot(owner, response.maxSnapshotMs, requestKind)
    }
    if (!response.ok) {
      throw new Error(response.error)
    }
    return response
  }
}

let sharedClient: Promise<MantaJournalSqliteWorkerClient> | null = null
let reportedMissingBundle = false

export function getMantaJournalSqliteClient(): Promise<MantaJournalSqliteWorkerClient> {
  if (sharedClient) {
    return sharedClient
  }
  const pending = locateForeignSqliteReaderEntry(__dirname).then((workerPath) => {
    if (!workerPath && sharedClient === pending) {
      sharedClient = null
    }
    if (workerPath) {
      reportedMissingBundle = false
    }
    return new MantaJournalSqliteWorkerClient({
      ...(workerPath ? {} : { log: reportMissingBundleOnce }),
      workerFactory: () => {
        if (!workerPath) {
          throw new Error(`Manta journal SQLite worker entry not found under ${__dirname}`)
        }
        return spawnWorkerThread(workerPath, { name: 'manta-foreign-sqlite-reader' })
      }
    })
  })
  sharedClient = pending
  return pending
}

function reportMissingBundleOnce(message: string): void {
  if (!reportedMissingBundle) {
    reportedMissingBundle = true
    console.warn(message)
  }
}

export async function discoverMantaJournalRowsViaWorker(args: {
  dbPath: string
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  issues: AiVaultScanIssue[]
  signal?: AbortSignal
}): Promise<MantaJournalDiscoveryRow[]> {
  return (await getMantaJournalSqliteClient()).discover(args)
}

export async function parseMantaJournalSessionViaWorker(args: {
  dbPath: string
  mantaSessionId: string
  platform: NodeJS.Platform
  fullFirstUserPrompt?: boolean
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  signal?: AbortSignal
}): Promise<AiVaultSession | null> {
  return (await getMantaJournalSqliteClient()).parse(args)
}

export async function captureMantaJournalSessionViaWorker(args: {
  dbPath: string
  mantaSessionId: string
  platform: NodeJS.Platform
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  resume?: MantaJournalCaptureResume
  signal?: AbortSignal
}): Promise<MantaJournalCaptureValue> {
  return (await getMantaJournalSqliteClient()).capture(args)
}

function parseMantaJournalCaptureValue(value: unknown): MantaJournalCaptureValue {
  const { session, messages } = parseOpenCodeSqliteCaptureValue(value)
  const record = asRecord(value)
  return {
    session,
    messages,
    mode: record?.mode === 'append' ? 'append' : 'replace',
    committedSequence: typeof record?.committedSequence === 'number' ? record.committedSequence : 0,
    ...(typeof record?.prefixHash === 'string' && record.prefixHash.length > 0
      ? { prefixHash: record.prefixHash }
      : {})
  }
}
