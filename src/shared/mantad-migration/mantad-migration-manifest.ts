import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import type { Automation } from '../automations/automation-definition'
import type { AutomationRun } from '../automations/history/automation-run'
import type { MantadMigrationManifestVersion } from './mantad-migration-manifest-validation'
import type { ProjectGroup } from '../project/groups/project-group-types'
import type { Repo } from '../repository/repo-types'
import type { SparsePreset } from '../worktree/create-types'
import type { WorkspaceLineage, WorktreeLineage } from '../worktree/lineage-types'
import type { WorktreeMeta } from '../worktree/meta-types'
import type { RetiredNameRegistry } from '../worktree/naming/retired-name-registry'
import type { WorkspaceSessionState } from '../workspace-session/workspace-session-state-types'
import type { MantadMigrationClientStatePayload } from './mantad-migration-client-state'
import type {
  MantadMigrationSnapshotUploadState,
  MantadMigrationTerminalScrollbackSnapshot
} from './mantad-migration-scrollback'
import type { MantadMigrationBlobUploadState } from './mantad-migration-blob-transfer'

import { isPlainRecord } from '../validation/plain-record'

/** The relay-era SSH source: on the wire it never carries `kind` (see mantad-migration-source-kind). */
export type MantadMigrationSshManifestSource = {
  sshTargetId: string
  sshTargetGeneration: number | null
  targetLabel: string
}

/** Explicit desktop WSL project scope prevents destination path inference; generation orders delta moves. */
export type MantadMigrationLocalWslManifestSource = {
  kind: 'local-wsl'
  distro: string
  /** The distro's registry id, when known: a re-registered distro of the same name is another one. */
  distroGuid?: string
  scopeRepoIds: string[]
  scopeFolderWorkspaceIds: string[]
  generation: number
}

export type MantadMigrationManifestSource =
  | MantadMigrationSshManifestSource
  | MantadMigrationLocalWslManifestSource

export type MantadMigrationCatalogPayload = {
  repositories: Repo[]
  projectGroups: ProjectGroup[]
  folderWorkspaces: FolderWorkspace[]
  dormantState?: MantadMigrationDormantStatePayload
}

export type MantadMigrationDormantWorktreeMeta = {
  sourceKey: string
  worktreeId: string
  meta: WorktreeMeta
}

export type MantadMigrationDormantWorktreeLineage = {
  sourceKey: string
  worktreeId: string
  lineage: WorktreeLineage
}

export type MantadMigrationDormantWorkspaceLineage = {
  sourceKey: string
  childWorkspaceKey: string
  lineage: WorkspaceLineage
}

export type MantadMigrationDormantRetiredNames = {
  repoId: string
  registry: RetiredNameRegistry
}

export type MantadMigrationDormantRetirementNamespace = {
  sourceNamespaceKeys: string[]
  namespaceKey: string
  registry: RetiredNameRegistry
}

export type MantadMigrationAutomationRunHistoryRef = {
  sha256: string
  byteLength: number
}

export type MantadMigrationDormantStatePayload = {
  version: 1
  worktreeMeta: MantadMigrationDormantWorktreeMeta[]
  worktreeLineage: MantadMigrationDormantWorktreeLineage[]
  workspaceLineage: MantadMigrationDormantWorkspaceLineage[]
  sparsePresets: SparsePreset[]
  retiredWorktreeNames: MantadMigrationDormantRetiredNames[]
  retiredWorktreeNamespaces: MantadMigrationDormantRetirementNamespace[]
  workspaceSession?: WorkspaceSessionState
  terminalScrollbackSnapshots?: MantadMigrationTerminalScrollbackSnapshot[]
  automations?: Automation[]
  /** Inline runs, as older desktops send them; never alongside `automationRunHistory`. */
  automationRuns?: AutomationRun[]
  /** Digest of the runs sent as an `automation-run-history` blob, so history never bounds the manifest. */
  automationRunHistory?: MantadMigrationAutomationRunHistoryRef
  /** Client-owned durable intent projected to the destination authority. */
  clientState?: MantadMigrationClientStatePayload
}

export type MantadMigrationManifest = {
  version: MantadMigrationManifestVersion
  migrationId: string
  createdAt: string
  source: MantadMigrationManifestSource
  payload: MantadMigrationCatalogPayload
  /** Destination runtime identity used to re-key desktop routing after commit. */
  destinationEnvironmentId?: string
  manifestSha256: string
}

export type MantadMigrationImportReceipt = {
  version: MantadMigrationManifestVersion
  migrationId: string
  manifestSha256: string
  source: MantadMigrationManifestSource
  importedAt: string
  repositoryIds: string[]
  projectGroupIds: string[]
  folderWorkspaceIds: string[]
}

export type MantadMigrationStagedCatalog = {
  version: MantadMigrationManifestVersion
  manifest: MantadMigrationManifest
  stagedAt: string
}

export type MantadMigrationCatalogState =
  | {
      state: 'absent'
      migrationId: string
      manifestSha256: string
    }
  | {
      state: 'staged'
      migrationId: string
      manifestSha256: string
      stagedAt: string
      snapshotUploads?: MantadMigrationSnapshotUploadState[]
      /** Blobs staged so far; absent from hosts without the blob channel. */
      blobUploads?: MantadMigrationBlobUploadState[]
    }
  | {
      state: 'committed'
      migrationId: string
      manifestSha256: string
      receipt: MantadMigrationImportReceipt
    }

export type MantadMigrationCatalogAbortResult = MantadMigrationCatalogState & {
  aborted: boolean
  durableAbsent?: true
}

export type MantadMigrationCatalogReference = Pick<
  MantadMigrationManifest,
  'migrationId' | 'manifestSha256'
>

/** An abort by reference: no receipt, since an evicted one is rebuilt only from the manifest. */
export type MantadMigrationCatalogReferenceAbortResult = MantadMigrationCatalogReference & {
  state: 'absent' | 'committed'
  aborted: boolean
  durableAbsent?: true
  /** The receipt was flushed before this answer; older hosts never send it. */
  durableCommitted?: true
}

export function mantadMigrationManifestHashInput(
  manifest: Omit<MantadMigrationManifest, 'manifestSha256'>
): string {
  return serializeMantadMigrationValue(manifest)
}

export function serializeMantadMigrationValue(value: unknown): string {
  return JSON.stringify(canonicalizeJsonValue(value))
}

function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJsonValue)
  }
  if (!isPlainRecord(value)) {
    return value
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => [key, canonicalizeJsonValue(entry)])
  )
}
