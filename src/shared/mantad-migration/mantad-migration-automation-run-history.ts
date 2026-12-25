/** Finished automation runs travel as one blob; the signed manifest carries only its digest, so run
 * history never bounds the manifest. Format changes require a new capability. */
import type { AutomationRun } from '../automations/history/automation-run'
import type { MantadMigrationBlobDescriptor } from './mantad-migration-blob-transfer'
import {
  serializeMantadMigrationValue,
  type MantadMigrationAutomationRunHistoryRef,
  type MantadMigrationManifest
} from './mantad-migration-manifest'
import { parseMantadMigrationCatalogPayload } from './mantad-migration-manifest-validation'
import { requiredRecord } from './mantad-migration-dormant-value-validation'

const MANTAD_MIGRATION_AUTOMATION_RUN_HISTORY_VERSION = 1

/** Canonical, so a re-export of an unchanged source reproduces the journaled digest. */
export function serializeMantadMigrationAutomationRunHistory(
  runs: readonly AutomationRun[]
): string {
  return serializeMantadMigrationValue({
    version: MANTAD_MIGRATION_AUTOMATION_RUN_HISTORY_VERSION,
    runs
  })
}

export function mantadMigrationAutomationRunHistoryBlob(
  ref: MantadMigrationAutomationRunHistoryRef
): MantadMigrationBlobDescriptor {
  return { blobKind: 'automation-run-history', key: 'migration', ...ref }
}

/** Blobs the manifest itself names; its commit is refused until they are staged. */
export function mantadMigrationManifestBlobs(
  manifest: Pick<MantadMigrationManifest, 'payload'>
): MantadMigrationBlobDescriptor[] {
  const ref = manifest.payload.dormantState?.automationRunHistory
  return ref ? [mantadMigrationAutomationRunHistoryBlob(ref)] : []
}

/** The manifest with its runs inline, validated against its own catalog as inline runs would be. */
export function withMantadMigrationAutomationRunHistory<
  T extends Pick<MantadMigrationManifest, 'payload'>
>(manifest: T, text: string): T {
  let document: unknown
  try {
    document = JSON.parse(text)
  } catch {
    throw new Error('mantad_migration_automation_run_history_invalid')
  }
  const record = requiredRecord(document, 'mantad_migration_automation_run_history_invalid')
  if (record.version !== MANTAD_MIGRATION_AUTOMATION_RUN_HISTORY_VERSION) {
    throw new Error('mantad_migration_automation_run_history_version_unsupported')
  }
  const { automationRunHistory: _ref, ...dormantState } = manifest.payload.dormantState ?? {}
  return {
    ...manifest,
    payload: parseMantadMigrationCatalogPayload({
      ...manifest.payload,
      dormantState: { ...dormantState, automationRuns: record.runs }
    })
  }
}
