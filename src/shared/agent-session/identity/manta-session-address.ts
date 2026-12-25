import { isAgentSessionId } from './agent-session-id'
import { isTerminalHandle } from '../../terminal/terminal-handle-prefix'
import { MANTA_SESSION_ADDRESS_PREFIX } from './manta-session-address-prefix'

/** Manta-minted structured session identity (record id/MANTA_AGENT_SESSION_ID), never provider identity. Orchestration stores bare lineage-root ids after /clear,
 * not live replacement ids; derive mail spelling manta_session_id:<id> alongside run:/dispatch: addresses.
 * Resolve execution location from records. PTYs have no id today; never use pane keys because later agents inherit panes. */

declare const mantaSessionIdBrand: unique symbol
declare const mantaSessionAddressBrand: unique symbol

/** A bare Manta session id; only `isMantaSessionId` and `parseMantaSessionAddress` produce one. */
export type MantaSessionId = string & { readonly [mantaSessionIdBrand]: true }
/** An `manta_session_id:<id>` mail address; only `formatMantaSessionAddress` produces one. */
export type MantaSessionAddress = string & { readonly [mantaSessionAddressBrand]: true }

export function isMantaSessionId(id: string): id is MantaSessionId {
  return isAgentSessionId(id) && !isTerminalHandle(id)
}

/** A plain random UUID; the agent is on the record, never in the ID. */
export function createMantaSessionId(randomUuid: () => string): MantaSessionId {
  const id = randomUuid()
  // Always true for a UUID; the check brands the id without a type assertion.
  if (!isMantaSessionId(id)) {
    throw new Error(`Not an Manta session id: ${id}`)
  }
  return id
}

export function formatMantaSessionAddress(mantaSessionId: MantaSessionId): MantaSessionAddress {
  const address = `${MANTA_SESSION_ADDRESS_PREFIX}${mantaSessionId}`
  // Always true for a checked id; the check brands the address without a type assertion.
  if (!isMantaSessionAddress(address)) {
    throw new Error(`Not an Manta session id: ${mantaSessionId}`)
  }
  return address
}

/** The bare Manta session id of an `manta_session_id:<id>` address; anything else reads as null. */
export function parseMantaSessionAddress(address: string | null | undefined): MantaSessionId | null {
  if (!address?.startsWith(MANTA_SESSION_ADDRESS_PREFIX)) {
    return null
  }
  const id = address.slice(MANTA_SESSION_ADDRESS_PREFIX.length)
  return isMantaSessionId(id) ? id : null
}

function isMantaSessionAddress(address: string): address is MantaSessionAddress {
  return parseMantaSessionAddress(address) !== null
}
