import type { CodexHistoryDiskUsage } from '../../workspace-cleanup/codex-history-disk-usage'
import type {
  OldMantaChatsDeletion,
  OldMantaChatsPreview
} from '../../workspace-cleanup/old-manta-chats'
import type { MantaChatHistoryDiskUsage } from '../../workspace-cleanup/manta-chat-history-disk-usage'
import type {
  WorkspaceCleanupApplyResult,
  WorkspaceCleanupPreview,
  WorkspaceCleanupReport,
  WorkspaceCleanupRun
} from '../../workspace-cleanup/workspace-cleanup-run'
import type { WorkspaceCleanupScanResult } from '../../workspace-cleanup/workspace-cleanup'

export type WorkspaceCleanupRpcResults = {
  'workspaceCleanup.applyRules': WorkspaceCleanupApplyResult
  'workspaceCleanup.codexHistoryDiskUsage': CodexHistoryDiskUsage
  'workspaceCleanup.deleteOldMantaChats': OldMantaChatsDeletion
  'workspaceCleanup.oldMantaChats': OldMantaChatsPreview | null
  'workspaceCleanup.mantaChatHistoryDiskUsage': MantaChatHistoryDiskUsage
  'workspaceCleanup.preview': WorkspaceCleanupPreview
  'workspaceCleanup.releaseCodexHistoryDiskUsage': { released: boolean }
  'workspaceCleanup.report': WorkspaceCleanupReport
  'workspaceCleanup.reportUnsavedEditors': { recorded: boolean }
  'workspaceCleanup.runNow': WorkspaceCleanupRun
  'workspaceCleanup.scan': WorkspaceCleanupScanResult
}
