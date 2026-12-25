import {
  mantadMigrationAutomationRunHistoryBlob,
  withMantadMigrationAutomationRunHistory
} from '../../../../shared/mantad-migration/mantad-migration-automation-run-history'
import type { MantadMigrationManifest } from '../../../../shared/mantad-migration/mantad-migration-manifest'
import { readMantadMigrationBlob } from '../blob-transfer/mantad-migration-blob-staging'

/** The manifest signs the history's digest, so its rows import with the catalog or not at all. */
export function withStagedAutomationRunHistory(
  manifest: MantadMigrationManifest,
  blobRoot: string
): MantadMigrationManifest {
  const ref = manifest.payload.dormantState?.automationRunHistory
  if (!ref) {
    return manifest
  }
  const descriptor = mantadMigrationAutomationRunHistoryBlob(ref)
  return withMantadMigrationAutomationRunHistory(
    manifest,
    readMantadMigrationBlob(manifest, blobRoot, descriptor).toString('utf8')
  )
}
