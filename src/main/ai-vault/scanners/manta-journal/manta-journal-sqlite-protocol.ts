import type {
  AiVaultAgent,
  AiVaultScanIssue,
  AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { extractString } from '../../../../shared/text/trimmed-string'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import type { TranscriptMessage } from '../../transcripts/session-transcript-consumers'

export type MantaJournalDiscoveryRow = {
  sessionId: string
  nativeId: string | null
  agent: AiVaultAgent
  cwd: string | null
  mtimeMs: number
  lastSequence: number
}

export type MantaJournalDiscoverValue = {
  rows: MantaJournalDiscoveryRow[]
  issues: AiVaultScanIssue[]
}

export type MantaJournalCaptureResume = {
  afterSequence: number
  prefixHash: string
}

export type MantaJournalCaptureValue = {
  session: AiVaultSession | null
  messages: TranscriptMessage[]
  mode: 'append' | 'replace'
  committedSequence: number
  prefixHash?: string
}

export type MantaJournalDiscoverRequest = {
  id: number
  kind: 'mantaJournalDiscover'
  dbPath: string
  folderWorkspacePathsById?: Readonly<Record<string, string>>
}

export type MantaJournalParseRequest = {
  id: number
  kind: 'mantaJournalParse'
  dbPath: string
  mantaSessionId: string
  platform: NodeJS.Platform
  fullFirstUserPrompt?: boolean
  folderWorkspacePathsById?: Readonly<Record<string, string>>
}

export type MantaJournalCaptureRequest = {
  id: number
  kind: 'mantaJournalCapture'
  dbPath: string
  mantaSessionId: string
  platform: NodeJS.Platform
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  resume?: MantaJournalCaptureResume
}

export type MantaJournalSqliteRequest =
  | MantaJournalDiscoverRequest
  | MantaJournalParseRequest
  | MantaJournalCaptureRequest

export type MantaJournalSqliteResponse =
  | {
      id: number
      ok: true
      kind: 'mantaJournalDiscover'
      value: MantaJournalDiscoverValue
      maxSnapshotMs?: number
    }
  | {
      id: number
      ok: true
      kind: 'mantaJournalParse'
      value: AiVaultSession | null
      maxSnapshotMs?: number
    }
  | {
      id: number
      ok: true
      kind: 'mantaJournalCapture'
      value: MantaJournalCaptureValue
      maxSnapshotMs?: number
    }
  | { id: number; ok: false; error: string; maxSnapshotMs?: number }

export function isMantaJournalSqliteRequest(request: {
  kind: string
}): request is MantaJournalSqliteRequest {
  return (
    request.kind === 'mantaJournalDiscover' ||
    request.kind === 'mantaJournalParse' ||
    request.kind === 'mantaJournalCapture'
  )
}

export function resolveMantaJournalRecordCwd(
  launchDirectory: string | null,
  workspaceId: string | null,
  workspaceKind: string | null,
  folderWorkspacePathsById?: Readonly<Record<string, string>>
): string | null {
  if (launchDirectory) {
    return launchDirectory
  }
  if (!workspaceId) {
    return null
  }
  if (workspaceKind === 'folder') {
    return extractString(folderWorkspacePathsById?.[workspaceId])
  }
  return splitWorktreeIdForFilesystem(workspaceId)?.worktreePath ?? null
}
