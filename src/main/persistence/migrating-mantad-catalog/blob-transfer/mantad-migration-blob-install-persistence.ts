import { MANTAD_MIGRATION_BLOB_KIND_CONTRACTS } from '../../../../shared/mantad-migration/mantad-migration-blob-transfer'
import type { MantadMigrationManifest } from '../../../../shared/mantad-migration/mantad-migration-manifest'
import type { PersistedState } from '../../../../shared/manta-profiles/persisted-state-types'
import { resolveTerminalWorkspacePath } from '../../../../shared/shell/launch/terminal-startup-cwd'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { getDaemonHistoryDir } from '../../../daemon/launch/daemon-launch-paths'
import { getHistoryRoot } from '../../../pty/history/terminal-history-paths'
import type { StoreRuntimeState } from '../../loading-store/store-runtime-state'
import {
  findMantadMigrationImportReceipt,
  isMantadMigrationCommitDurable
} from '../catalog-commit/mantad-catalog-receipt-ledger'
import {
  installMantadMigrationReceivedBlobs,
  installMantadMigrationReceivedTerminalHistory,
  type MantadMigrationBlobInstall
} from './mantad-migration-blob-installers'
import { listMantadMigrationReceivedBlobNames } from './mantad-migration-blob-staging'
import {
  mantadMigrationStagingKey,
  type MantadMigrationRequestIdentity
} from './mantad-migration-staged-file'

type MantadMigrationBlobInstallRuntime = Pick<
  StoreRuntimeState,
  | 'state'
  | 'mantadMigrationBlobRoot'
  | 'mantadTerminalRestoreHints'
  | 'paneShellPath'
  | 'deferredShellHistoryWorktreeIds'
  | 'writeGeneration'
  | 'lastDurableWriteGeneration'
  | 'mantadMigrationCommitWriteGenerations'
>

type ClockOptions = { now?: () => Date }
type InstallOptions = ClockOptions & {
  /** Defer history installation while shells run in its worktree. */
  worktreeHasLiveShells?: (worktreeId: string) => boolean
}

const mantadMigrationBlobInstallContext = Symbol('MantadMigrationBlobInstallPersistence')
type MantadMigrationBlobInstallContext = {
  runtime: MantadMigrationBlobInstallRuntime
  /** One terminal-history install at a time, so two never race on a blob; it never rejects. */
  terminalHistoryInstalls: Promise<void>
  /** Migrations queued but not started: a repeated trigger (state polls) adds no second install. */
  queuedTerminalHistory: Set<string>
}

export class MantadMigrationBlobInstallPersistence {
  readonly [mantadMigrationBlobInstallContext]: MantadMigrationBlobInstallContext

  constructor(runtime: MantadMigrationBlobInstallRuntime) {
    this[mantadMigrationBlobInstallContext] = {
      runtime,
      terminalHistoryInstalls: Promise.resolve(),
      queuedTerminalHistory: new Set()
    }
  }

  /** Settles once every terminal-history install queued so far has finished or failed. */
  whenMantadMigrationTerminalHistoryInstalled(): Promise<void> {
    return this[mantadMigrationBlobInstallContext].terminalHistoryInstalls
  }

  /** Wait for durable commit or a restart could lose both the catalog and its consumed blobs. */
  installMantadMigrationReceivedBlobs(
    manifest: MantadMigrationManifest,
    options: InstallOptions = {}
  ): void {
    const receipt = findMantadMigrationImportReceipt(
      this[mantadMigrationBlobInstallContext].runtime.state,
      manifest
    )
    if (receipt?.manifestSha256 !== manifest.manifestSha256) {
      return
    }
    installCommitted(this[mantadMigrationBlobInstallContext], manifest, options)
  }

  /** Recover interrupted installs; disk-loaded receipts already prove durability. */
  installPendingMantadMigrationReceivedBlobs(options: InstallOptions = {}): void {
    const context = this[mantadMigrationBlobInstallContext]
    const { runtime } = context
    for (const receipt of [
      ...(runtime.state.mantadMigrationImportReceipts ?? []),
      ...(runtime.state.mantadMigrationEvictedReceipts ?? [])
    ]) {
      try {
        installCommitted(context, receipt, options)
      } catch (error) {
        console.error(
          `[mantad-migration] installing received blobs for ${receipt.migrationId} failed:`,
          error
        )
      }
    }
  }

  /** Only the runtime installs pending shell history. */
  hasPendingMantadMigrationShellHistory(): boolean {
    const { runtime } = this[mantadMigrationBlobInstallContext]
    return [
      ...(runtime.state.mantadMigrationImportReceipts ?? []),
      ...(runtime.state.mantadMigrationEvictedReceipts ?? [])
    ].some((receipt) =>
      listMantadMigrationReceivedBlobNames(
        runtime.mantadMigrationBlobRoot,
        receipt,
        'shell-history'
      ).some((key) => MANTAD_MIGRATION_BLOB_KIND_CONTRACTS['shell-history'].key.test(key))
    )
  }

  installDeferredMantadMigrationShellHistory(
    worktreeId: string,
    options: InstallOptions = {}
  ): void {
    const { runtime } = this[mantadMigrationBlobInstallContext]
    if (runtime.deferredShellHistoryWorktreeIds.has(worktreeId)) {
      this.installPendingMantadMigrationReceivedBlobs(options)
    }
  }

  /** Read without consuming. */
  peekMantadMigrationTerminalRestoreHint(
    paneKey: string,
    worktreeId: string,
    options: ClockOptions = {}
  ): string | null {
    return this[mantadMigrationBlobInstallContext].runtime.mantadTerminalRestoreHints.peek(
      paneKey,
      worktreeId,
      clock(options)
    )
  }

  /** Consume after spawn, even if it used a different cwd. */
  consumeMantadMigrationTerminalRestoreHint(paneKey: string, options: ClockOptions = {}): void {
    this[mantadMigrationBlobInstallContext].runtime.mantadTerminalRestoreHints.consume(
      paneKey,
      clock(options)
    )
  }
}

function installCommitted(
  context: MantadMigrationBlobInstallContext,
  migration: MantadMigrationRequestIdentity,
  options: InstallOptions
): void {
  if (!isMantadMigrationCommitDurable(context.runtime, migration)) {
    return
  }
  const install = blobInstall(context.runtime, migration, options)
  queueTerminalHistoryInstall(context, install)
  installMantadMigrationReceivedBlobs(install)
}

function queueTerminalHistoryInstall(
  context: MantadMigrationBlobInstallContext,
  install: MantadMigrationBlobInstall
): void {
  const key = mantadMigrationStagingKey(install.migration)
  if (context.queuedTerminalHistory.has(key)) {
    return
  }
  context.queuedTerminalHistory.add(key)
  context.terminalHistoryInstalls = context.terminalHistoryInstalls.then(async () => {
    context.queuedTerminalHistory.delete(key)
    try {
      await installMantadMigrationReceivedTerminalHistory(install)
    } catch (error) {
      console.error(
        `[mantad-migration] installing terminal history for ${install.migration.migrationId} failed:`,
        error
      )
    }
  })
}

function blobInstall(
  runtime: MantadMigrationBlobInstallRuntime,
  migration: MantadMigrationRequestIdentity,
  options: InstallOptions
): MantadMigrationBlobInstall {
  return {
    migration,
    root: runtime.mantadMigrationBlobRoot,
    terminalRestoreHints: runtime.mantadTerminalRestoreHints,
    shellHistoryRoot: getHistoryRoot(),
    terminalHistoryRoot: getDaemonHistoryDir(),
    paneShellPath: () => runtime.paneShellPath(runtime.state.settings?.terminalDefaultShell),
    worktreeHasLiveShells: options.worktreeHasLiveShells,
    deferredShellHistoryWorktreeIds: runtime.deferredShellHistoryWorktreeIds,
    paneWorktreeId: (paneKey) => findPaneWorktreeId(runtime.state, paneKey),
    workspacePath: (worktreeId) => findWorkspacePath(runtime.state, worktreeId),
    now: clock(options)
  }
}

function clock(options: ClockOptions): number {
  return (options.now ?? (() => new Date()))().getTime()
}

// Same root a new terminal in this workspace opens at.
function findWorkspacePath(state: PersistedState, worktreeId: string): string | null {
  return resolveTerminalWorkspacePath(
    worktreeId,
    (id) => state.folderWorkspaces.find((folder) => folder.id === id)?.folderPath
  )
}

// The commit merged the moved session in with its worktree ids unchanged.
function findPaneWorktreeId(state: PersistedState, paneKey: string): string | null {
  const tabId = parsePaneKey(paneKey)?.tabId
  if (!tabId) {
    return null
  }
  const sessions = [state.workspaceSession, ...Object.values(state.workspaceSessionsByHostId ?? {})]
  for (const session of sessions) {
    for (const [worktreeId, tabs] of Object.entries(session?.tabsByWorktree ?? {})) {
      if (tabs.some((tab) => tab.id === tabId)) {
        return worktreeId
      }
    }
  }
  return null
}
