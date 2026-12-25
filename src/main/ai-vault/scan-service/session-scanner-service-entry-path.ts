import { getForkedChildEntryPath } from '../../worker-threads/forked-child-entry-path'

// mantad resolves this literal beside mantad.js; build-mantad.mjs emits it from MANTAD_CHILD_ENTRY_POINTS.
export const AI_VAULT_SERVICE_ENTRY_FILENAME = 'session-scanner-service-entry.js'

export function getAiVaultServiceEntryPath(): string {
  return getForkedChildEntryPath(AI_VAULT_SERVICE_ENTRY_FILENAME)
}
