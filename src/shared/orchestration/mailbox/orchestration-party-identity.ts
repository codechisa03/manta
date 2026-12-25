import type { MantaSessionId } from '../../agent-session/identity/manta-session-address'

/** PTY parties use terminal handle/pane, structured parties use Manta session identity (manta_session_id:<id>).
 * Structured workers also have handles/panes; ordinary chats do not. Build identity at lookup boundaries and pass it whole. */
export type OrchestrationPartyIdentity = Readonly<{
  /** Mailbox address the party sends from and reads: its terminal handle, else its session address. */
  address: string
  terminalHandle: string | null
  paneKey: string | null
  /** The bare Manta session id the party is addressed by; mail spells it `manta_session_id:<id>`. */
  mantaSessionId: MantaSessionId | null
}>
