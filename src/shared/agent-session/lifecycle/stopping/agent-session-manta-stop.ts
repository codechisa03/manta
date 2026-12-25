// The host records quit/update/crash/reboot on the cut-turn row for Continue. Unknown wire causes retain the row's words without a named cause.

/** `reboot`: the computer restarted, which ends even agents the terminal host keeps. */
export const AGENT_SESSION_MANTA_STOP_CAUSES = ['update', 'quit', 'crash', 'reboot'] as const
/** The row's presentation, so a client that re-words host rows it can't name passes it through. */
export const AGENT_SESSION_MANTA_STOP_PRESENTATION = 'manta-stop'
export type AgentSessionMantaStopCause = (typeof AGENT_SESSION_MANTA_STOP_CAUSES)[number]
export type AgentSessionMantaStop = { cause: AgentSessionMantaStopCause }

export function isAgentSessionMantaStopCause(value: unknown): value is AgentSessionMantaStopCause {
  return AGENT_SESSION_MANTA_STOP_CAUSES.some((cause) => cause === value)
}

/** Nobody chose this stop, so no offer was recorded before it: startup records the cut itself. */
export function isUnplannedAgentSessionMantaStop(
  cause: AgentSessionMantaStopCause | null | undefined
): boolean {
  return cause === 'crash' || cause === 'reboot'
}

/** The stop a row states, when this build knows its cause. */
export function readAgentSessionMantaStop(value: unknown): AgentSessionMantaStop | undefined {
  const cause =
    typeof value === 'object' && value !== null && 'cause' in value ? value.cause : undefined
  return isAgentSessionMantaStopCause(cause) ? { cause } : undefined
}
