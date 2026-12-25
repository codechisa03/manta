import { join } from 'node:path'
import { mantaUserDir } from '../../../credentials/manta-user-directory'

export const MANAGED_HOOK_SCRIPTS_DIR_NAME = 'agent-hooks'

// Parallel Manta instances must share one user-wide script path.
export function getSharedManagedScriptPath(scriptFileName: string): string {
  return join(mantaUserDir(), MANAGED_HOOK_SCRIPTS_DIR_NAME, scriptFileName)
}
