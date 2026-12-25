import { isMantaSessionId, type MantaSessionId } from './manta-session-address'

/** A literal Manta session id for a test, checked by the same predicate production uses. */
export function testMantaSessionId(id: string): MantaSessionId {
  if (!isMantaSessionId(id)) {
    throw new Error(`Not an Manta session id: ${id}`)
  }
  return id
}
