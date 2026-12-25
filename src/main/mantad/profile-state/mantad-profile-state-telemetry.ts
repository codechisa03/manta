import type { MantadProfileStateAuthoritySelection } from '../../../shared/remote-runtime/mantad-distribution/mantad-health-types'

/** Exclude paths, profile IDs and serialized state from fleet telemetry. */
export type { MantadProfileStateAuthoritySelection }

type MantadProfileStateTelemetrySink = (line: string) => void

export function formatMantadProfileStateAuthoritySelected(
  selection: MantadProfileStateAuthoritySelection
): string {
  // Select fields explicitly so structural typing cannot leak extra runtime data.
  return `[mantad-telemetry] ${JSON.stringify({
    event: 'profile_state_authority_selected',
    backend: selection.backend,
    classification: selection.classification,
    authority_mode: selection.authority_mode,
    runtime: selection.runtime,
    migrated: selection.migrated
  })}`
}

/** Use stderr without desktop dependencies; telemetry failures must not block serving. */
export function emitMantadProfileStateAuthoritySelected(
  selection: MantadProfileStateAuthoritySelection,
  sink: MantadProfileStateTelemetrySink = (line) => console.error(line)
): void {
  try {
    sink(formatMantadProfileStateAuthoritySelected(selection))
  } catch {}
}
