import { hasModernAutomationLaunchSetup } from '../../../../shared/automations/launch/automation-launch-setup'
import { automationCanonicalLaunchSetup } from '../../../../shared/automations/launch/automation-canonical-launch-setup'
import { AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY } from '../../../../shared/automations/automation-runtime-capabilities'
import {
  parseMantadMigrationCatalogAbortResult,
  parseMantadMigrationCatalogState
} from '../../../../shared/mantad-migration/mantad-migration-catalog-state'

import type {
  MantadMigrationCatalogAbortResult,
  MantadMigrationCatalogState,
  MantadMigrationManifest
} from '../../../../shared/mantad-migration/mantad-migration-manifest'

import {
  findUnsupportedMigrationBlobKind,
  mantadMigrationBlobKindUnsupportedBlocker
} from '../../../../shared/mantad-migration/mantad-migration-blob-transfer'

import type { MantadMigrationBlobDescriptor } from '../../../../shared/mantad-migration/mantad-migration-blob-transfer'
import { mantadMigrationManifestBlobs } from '../../../../shared/mantad-migration/mantad-migration-automation-run-history'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { assertMantadMigrationRequestFits } from './mantad-migration-request-budget'
import { hasExtraAgentArgs } from '../../../../shared/agent-launch/startup/automation-extra-agent-args'
import { requiredMantadMigrationSourceCapability } from '../../../../shared/mantad-migration/mantad-migration-source-kind'
import type { CatalogRequestOptions } from './mantad-migration-request'
import { sendSupportedMigrationRequest } from './mantad-migration-request'

type MantadCatalogMigrationOperation = 'abort' | 'commit' | 'stage' | 'state'

const METHOD_BY_OPERATION: Record<MantadCatalogMigrationOperation, string> = {
  abort: 'mantad.migration.abortCatalog',
  commit: 'mantad.migration.commitCatalog',
  stage: 'mantad.migration.stageCatalog',
  state: 'mantad.migration.catalogState'
}

export function stageRemoteMantadMigrationCatalog(
  pairingCode: string,
  manifest: MantadMigrationManifest,
  options: CatalogRequestOptions = {}
): Promise<MantadMigrationCatalogState> {
  return requestCatalogState(pairingCode, 'stage', manifest, options)
}

/** Expected blobs make the destination refuse incomplete commits. */
export async function commitRemoteMantadMigrationCatalog(
  pairingCode: string,
  manifest: MantadMigrationManifest,
  options: CatalogRequestOptions & {
    expectedBlobs?: readonly MantadMigrationBlobDescriptor[]
  } = {}
): Promise<MantadMigrationCatalogState> {
  const result = await request(pairingCode, 'commit', manifest, options, options.expectedBlobs)
  return parseMantadMigrationCatalogState(result, manifest)
}

export function readRemoteMantadMigrationCatalogState(
  pairingCode: string,
  manifest: MantadMigrationManifest,
  options: CatalogRequestOptions = {}
): Promise<MantadMigrationCatalogState> {
  return requestCatalogState(pairingCode, 'state', manifest, options)
}

export async function abortRemoteMantadMigrationCatalog(
  pairingCode: string,
  manifest: MantadMigrationManifest,
  options: CatalogRequestOptions = {}
): Promise<MantadMigrationCatalogAbortResult> {
  const result = await request(pairingCode, 'abort', manifest, options)
  const parsed = parseMantadMigrationCatalogAbortResult(result, manifest)
  // Older already-absent replies prove no durability, unlike real aborts.
  if (parsed.state === 'absent' && !parsed.aborted && parsed.durableAbsent !== true) {
    throw new Error('mantad_migration_abort_durability_unverifiable:destination_update_required')
  }
  return parsed
}

async function requestCatalogState(
  pairingCode: string,
  operation: Exclude<MantadCatalogMigrationOperation, 'abort'>,
  manifest: MantadMigrationManifest,
  options: CatalogRequestOptions
): Promise<MantadMigrationCatalogState> {
  const result = await request(pairingCode, operation, manifest, options)
  return parseMantadMigrationCatalogState(result, manifest)
}

async function request(
  pairingCode: string,
  operation: MantadCatalogMigrationOperation,
  manifest: MantadMigrationManifest,
  options: CatalogRequestOptions,
  expectedBlobs: readonly MantadMigrationBlobDescriptor[] = []
): Promise<unknown> {
  const pairing = parsePairingCode(pairingCode)
  if (!pairing) {
    throw new Error('mantad_migration_pairing_code_invalid')
  }
  // Preserve exact { manifest } wire shape for blob-free and SSH moves.
  const params = expectedBlobs.length > 0 ? { manifest, expectedBlobs } : { manifest }
  // Validation-size limits can exceed sealed-frame capacity; reject before the host closes the socket.
  assertMantadMigrationRequestFits(params)
  const imports = operation === 'stage' || operation === 'commit'
  const carriesExtraAgentArgs =
    imports &&
    (manifest.payload.dormantState?.automations ?? []).some((automation) =>
      hasExtraAgentArgs(automation.extraAgentArgs)
    )
  // An older host would drop the blob a manifest names and import without its rows.
  const requiredBlobs = imports
    ? [...expectedBlobs, ...mantadMigrationManifestBlobs(manifest)]
    : expectedBlobs
  const response = await sendSupportedMigrationRequest(
    pairing,
    METHOD_BY_OPERATION[operation],
    params,
    options,
    carriesExtraAgentArgs,
    // Recheck source capabilities on every operation; older hosts may misparse non-SSH sources.
    requiredMantadMigrationSourceCapability(manifest.source),
    // Hosts without blob capability would strip expectedBlobs and commit unchecked.
    (capabilities) => {
      if (
        imports &&
        (manifest.payload.dormantState?.automations ?? []).some((automation) =>
          hasModernAutomationLaunchSetup(automationCanonicalLaunchSetup(automation))
        ) &&
        !capabilities.includes(AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY)
      ) {
        throw new Error(
          'Update Manta on the destination host to keep automation agent launch settings.'
        )
      }
      const unsupported = findUnsupportedMigrationBlobKind(requiredBlobs, capabilities)
      if (unsupported) {
        throw new Error(mantadMigrationBlobKindUnsupportedBlocker(unsupported))
      }
    }
  )
  if (!response.ok) {
    throw new Error(`mantad_migration_${operation}_failed:${response.error.message}`)
  }
  return response.result
}
