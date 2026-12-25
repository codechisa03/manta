// Validate blob contents before commit; install only advertised kinds after durable commit.
import { servesWslMovedPaneHistory } from '../../../mantad/migration/mantad-migration-wsl-destination'
import { readFileSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import type { MantadMigrationBlobKind } from '../../../../shared/mantad-migration/mantad-migration-blob-transfer'
import type { MantadMigrationManifest } from '../../../../shared/mantad-migration/mantad-migration-manifest'
import {
  MANTAD_MIGRATION_TERMINAL_RESTORE_HINTS_KEY,
  parseMantadMigrationTerminalRestoreHintsText,
  type MantadMigrationTerminalRestoreHint
} from '../../../../shared/mantad-migration/mantad-migration-terminal-restore-hints'
import { errorMessage } from '../../../../shared/errors/error-message'
import { syncDirectoryDurablySync } from '../../../filesystem/durable-file-write'
import {
  getMantadMigrationReceivedBlobPath,
  stagedMantadMigrationBlobFiles
} from './mantad-migration-blob-staging'
import {
  mantadMigrationStagingKey,
  type MantadMigrationRequestIdentity
} from './mantad-migration-staged-file'
import {
  assertMantadMigrationShellHistoryValid,
  installMantadMigrationShellHistory
} from '../terminal-history/mantad-shell-history-installer'
import {
  assertMantadMigrationTerminalHistoryValid,
  installMantadMigrationTerminalHistory
} from '../terminal-history/mantad-terminal-history-installer'
import type {
  MantadTerminalRestoreHintPlacement,
  MantadTerminalRestoreHintStore
} from '../terminal-history/mantad-terminal-restore-hint-store'

type MantadMigrationStagedBlobFile = {
  key: string
  path: string
  manifest: MantadMigrationManifest
}

type MantadMigrationBlobContentCheck = (file: MantadMigrationStagedBlobFile) => void

const UTF8 = new TextDecoder('utf-8', { fatal: true })

const BLOB_CONTENT_CHECKS: Partial<Record<MantadMigrationBlobKind, MantadMigrationBlobContentCheck>> =
  {
    'terminal-restore-hints': ({ path }) => {
      parseMantadMigrationTerminalRestoreHintsText(decodeUtf8(readFileSync(path)))
    },
    'shell-history': ({ key, path, manifest }) => {
      assertMantadMigrationShellHistoryValid(key, path, manifest.payload)
    },
    'terminal-history': ({ key, path, manifest }) => {
      assertMantadMigrationTerminalHistoryValid(key, path, manifest)
    }
  }

/** Reject malformed content before commit while the source still owns everything. */
export function assertMantadMigrationBlobContentsValid(
  manifest: MantadMigrationManifest,
  root: string
): void {
  for (const { descriptor, path } of stagedMantadMigrationBlobFiles(manifest, root)) {
    const check = BLOB_CONTENT_CHECKS[descriptor.blobKind]
    if (!check) {
      continue
    }
    try {
      check({ key: descriptor.key, path, manifest })
    } catch (error) {
      const reason = errorMessage(error)
      throw new Error(`mantad_migration_blob_content_invalid:${descriptor.blobKind}:${reason}`)
    }
  }
}

export type MantadMigrationBlobInstall = {
  migration: MantadMigrationRequestIdentity
  root: string
  terminalRestoreHints: MantadTerminalRestoreHintStore
  /** This host's getHistoryRoot(). */
  shellHistoryRoot: string
  /** This host's `getDaemonHistoryDir()`, where its terminals' checkpoints live. */
  terminalHistoryRoot: string
  /** The shell binary a new pane on this host would actually run. */
  paneShellPath: () => string
  /** Defer without runtime evidence: shells surviving a restart could overwrite installed history. */
  worktreeHasLiveShells?: (worktreeId: string) => boolean
  deferredShellHistoryWorktreeIds: Set<string>
  paneWorktreeId: (paneKey: string) => string | null
  /** The workspace's folder on this host, or null when it is not here. */
  workspacePath: (worktreeId: string) => string | null
  now: number
}

/** Retain failed blobs for retry; installed-migration markers prevent consumed hints from reviving. */
export function installMantadMigrationReceivedBlobs(install: MantadMigrationBlobInstall): void {
  let firstError: unknown = null
  // Keep failures independent so other blob kinds can still install.
  for (const installKind of [
    installTerminalRestoreHints,
    installShellHistory,
    removeImportedAutomationRunHistory
  ]) {
    try {
      installKind(install)
    } catch (error) {
      firstError ??= error
    }
  }
  if (firstError !== null) {
    throw firstError
  }
}

// The durable commit already holds these runs; the blob only served that commit.
function removeImportedAutomationRunHistory(install: MantadMigrationBlobInstall): void {
  rmSync(
    getMantadMigrationReceivedBlobPath(install.root, install.migration, {
      blobKind: 'automation-run-history',
      key: 'migration'
    }),
    { force: true }
  )
}

/** A failure keeps the blob for the next install; callers serialize these so two never race on one blob. */
export async function installMantadMigrationReceivedTerminalHistory(
  install: MantadMigrationBlobInstall
): Promise<void> {
  // Only a WSL host advertises terminal history, so no other destination should hold any.
  if (!servesWslMovedPaneHistory()) {
    return
  }
  await installMantadMigrationTerminalHistory({
    migration: install.migration,
    root: install.root,
    historyRoot: install.terminalHistoryRoot,
    paneWorktreeId: install.paneWorktreeId,
    workspacePath: install.workspacePath,
    now: install.now
  })
}

function installShellHistory(install: MantadMigrationBlobInstall): void {
  if (!install.worktreeHasLiveShells) {
    return
  }
  installMantadMigrationShellHistory({
    migration: install.migration,
    root: install.root,
    historyRoot: install.shellHistoryRoot,
    paneShellPath: install.paneShellPath,
    worktreeHasLiveShells: install.worktreeHasLiveShells,
    deferredWorktreeIds: install.deferredShellHistoryWorktreeIds,
    now: install.now
  })
}

function installTerminalRestoreHints(install: MantadMigrationBlobInstall): void {
  const path = getMantadMigrationReceivedBlobPath(install.root, install.migration, {
    blobKind: 'terminal-restore-hints',
    key: MANTAD_MIGRATION_TERMINAL_RESTORE_HINTS_KEY
  })
  let bytes: Buffer
  try {
    bytes = readFileSync(path)
  } catch {
    return
  }
  const migrationKey = mantadMigrationStagingKey(install.migration)
  if (!install.terminalRestoreHints.hasInstalledMigration(migrationKey)) {
    try {
      const document = parseMantadMigrationTerminalRestoreHintsText(decodeUtf8(bytes))
      install.terminalRestoreHints.install(
        { migrationKey, migrationId: install.migration.migrationId },
        placeHints(document.hints, install.paneWorktreeId),
        install.now
      )
    } catch (error) {
      if (!isHintFormatError(error)) {
        throw error
      }
      // Pre-commit validation passed; damaged hints can only fall back to the default folder now.
      console.error(
        `[mantad-migration] dropped unreadable terminal restore hints for ${install.migration.migrationId}:`,
        error
      )
    }
  }
  rmSync(path, { force: true })
  syncDirectoryDurablySync(dirname(path))
}

// Drop hints whose panes have no worktree on this host.
function placeHints(
  hints: readonly MantadMigrationTerminalRestoreHint[],
  paneWorktreeId: (paneKey: string) => string | null
): MantadTerminalRestoreHintPlacement[] {
  return hints.flatMap((hint) => {
    const worktreeId = paneWorktreeId(hint.paneKey)
    return worktreeId ? [{ ...hint, worktreeId }] : []
  })
}

function decodeUtf8(bytes: Buffer): string {
  try {
    return UTF8.decode(bytes)
  } catch {
    throw new Error('mantad_migration_terminal_restore_hints_not_utf8')
  }
}

function isHintFormatError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('mantad_migration_terminal_restore_')
}
