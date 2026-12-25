import { MANTA_SESSION_ADDRESS_PREFIX } from '../../../../shared/agent-session/identity/manta-session-address-prefix'

/** Format bare ids as session addresses (NULL stays NULL); never strip addresses and risk matching handles or Runs. */
export function mantaSessionAddressSql(mantaSessionIdSql: string): string {
  return `('${MANTA_SESSION_ADDRESS_PREFIX}' || ${mantaSessionIdSql})`
}

/** The bare id a session address names, NULL for anything else; comparing ids lets the id index serve. */
export function mantaSessionIdOfAddressSql(addressSql: string): string {
  return `(CASE WHEN substr(${addressSql}, 1, ${MANTA_SESSION_ADDRESS_PREFIX.length}) = '${MANTA_SESSION_ADDRESS_PREFIX}'
    THEN substr(${addressSql}, ${MANTA_SESSION_ADDRESS_PREFIX.length + 1}) END)`
}
