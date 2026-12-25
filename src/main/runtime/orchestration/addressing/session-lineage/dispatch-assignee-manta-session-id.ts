import {
  parseMantaSessionAddress,
  type MantaSessionId
} from '../../../../../shared/agent-session/identity/manta-session-address'
import { structuredWorkerMantaSessionIdForIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { canonicalMantaSessionId } from './canonical-manta-session-id'

/** Resolve structured incarnations or chat addresses to bare session ids; PTYs have none. */
export function dispatchAssigneeMantaSessionId(assignee: {
  handle: string
  processIncarnation: string | null | undefined
}): MantaSessionId | null {
  const mantaSessionId =
    structuredWorkerMantaSessionIdForIncarnation(assignee.processIncarnation) ??
    parseMantaSessionAddress(assignee.handle)
  return mantaSessionId === null ? null : canonicalMantaSessionId(mantaSessionId)
}
