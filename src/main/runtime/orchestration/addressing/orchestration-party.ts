import {
  formatMantaSessionAddress,
  isMantaSessionId,
  parseMantaSessionAddress,
  type MantaSessionId
} from '../../../../shared/agent-session/identity/manta-session-address'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '../../../../shared/orchestration/orchestration-session-caller-codes'
import {
  isRecordedStructuredWorkerSession,
  resolveStructuredWorkerIdentity,
  resolveStructuredWorkerIdentityForRoot
} from '../terminal-authority/structured-sessions/structured-worker-authority'
import type { StructuredWorkerIdentity } from '../terminal-authority/structured-sessions/structured-worker-identity'
import { canonicalMantaSessionId } from './session-lineage/canonical-manta-session-id'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { SessionPartyReader } from './session-party-reader'
import { mailboxAddressOf } from './orchestration-caller-identity'
import type { OrchestrationPartyIdentity as OrchestrationParty } from '../../../../shared/orchestration/mailbox/orchestration-party-identity'
import { OrchestrationError } from '../orchestration-error'

/** A party named by an Manta session id: a structured worker, or a chat. */
export type OrchestrationSessionParty = OrchestrationParty &
  Readonly<{ mantaSessionId: MantaSessionId }>

const NO_EFFECTS = { effectsApplied: false } as const

/** The party an Manta session id names. Throws when it is a worker this host lost the identity of. */
export function resolveMantaSessionParty(
  mantaSessionId: MantaSessionId,
  db: SessionPartyReader | null | undefined,
  store?: Parameters<typeof canonicalMantaSessionId>[1]
): OrchestrationSessionParty {
  const id = canonicalMantaSessionId(mantaSessionId, store)
  const worker = resolveStructuredWorkerIdentityForRoot(id, db)
  const party = sessionPartyFromWorkerIdentity(
    id,
    worker,
    !worker && Boolean(db && isRecordedStructuredWorkerSession(id, db))
  )
  if (!party) {
    // Without its handle, one worker would split into two parties and bind as a chat.
    throw new OrchestrationError(
      CODES.notLive,
      `Agent session ${id} is a structured worker whose worker identity this host no longer has, so orchestration cannot address it. No effects were applied.`,
      NO_EFFECTS
    )
  }
  return party
}

export function sessionPartyFromWorkerIdentity(
  id: MantaSessionId,
  worker: Pick<StructuredWorkerIdentity, 'handle' | 'paneKey'> | null,
  recordedWorker: boolean
): OrchestrationSessionParty | undefined {
  if (!worker && recordedWorker) {
    return undefined
  }
  const key = { terminalHandle: worker?.handle ?? null, mantaSessionId: id }
  return {
    ...key,
    address: mailboxAddressOf(key) ?? formatMantaSessionAddress(id),
    paneKey: worker?.paneKey ?? null
  }
}

/** The party an address names; a PTY handle is itself and costs no lookup. */
export function resolveOrchestrationParty(
  address: string,
  db: OrchestrationDb | null | undefined
): OrchestrationParty {
  const mantaSessionId = parseMantaSessionAddress(address)
  if (mantaSessionId) {
    return resolveMantaSessionParty(mantaSessionId, db)
  }
  const worker = resolveStructuredWorkerIdentity(address, db)
  return {
    address,
    terminalHandle: address,
    paneKey: worker?.paneKey ?? null,
    mantaSessionId:
      worker && isMantaSessionId(worker.sessionId) ? canonicalMantaSessionId(worker.sessionId) : null
  }
}

/** How a preamble names a party: a session by its Manta session ID (its `/clear` root), else its handle. */
export function mantaSessionIdOrHandle(
  address: string,
  db: OrchestrationDb | null | undefined
): string {
  const { mantaSessionId } = resolveOrchestrationParty(address, db)
  return mantaSessionId === null ? address : formatMantaSessionAddress(mantaSessionId)
}

/** A caller named by a param: naming a chat's address proves nothing, unlike its own session id. */
export function resolveDeclaredCallerParty(
  address: string,
  db: OrchestrationDb | null | undefined
): OrchestrationParty {
  const party = resolveOrchestrationParty(address, db)
  if (party.terminalHandle === null) {
    throw new OrchestrationError(
      CODES.chatNotDeclarable,
      `Agent session ${party.mantaSessionId} is a chat, and a chat is identified only by the Manta session ID its own environment sends, never by naming it. No effects were applied.`,
      NO_EFFECTS
    )
  }
  return party
}

/** Resolve terminals, workers and chats; chat assignments use the /clear root address for later reports. */
export function resolveDispatchAssigneeParty(
  address: string,
  db: OrchestrationDb | null | undefined
): OrchestrationParty {
  return resolveOrchestrationParty(address, db)
}
