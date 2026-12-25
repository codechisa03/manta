/** A supervised foreground server's side of its supervisor's IPC channel. Losing the channel ends this process; a candidate serves nothing until its cutover commits. */
import {
  MANTA_SERVE_CANDIDATE_TXN_ENV,
  MANTA_SERVE_SUPERVISOR_IPC_ENV,
  MANTAD_SUPERVISOR_IPC_VERSION,
  mantadSupervisorMessage,
  parseMantadSupervisorMessage,
  type MantadCandidateBound,
  type MantadSupervisorMessage
} from '../../../shared/remote-runtime/serve-supervisor/mantad-supervised-update-handoff'

type SupervisedProcess = {
  env: NodeJS.ProcessEnv
  connected?: boolean
  send?: (message: unknown) => boolean
  on(event: string, listener: (value: unknown) => void): unknown
  off(event: string, listener: (value: unknown) => void): unknown
}

export class MantadSupervisorLostError extends Error {
  constructor(reason: string) {
    super(`The update supervisor is gone (${reason}); this server stops without serving.`)
  }
}

let owned = false
let candidate: MantadCandidateCommit | null = null

/** One cutover's gate: `arm` before the profile is taken, `commit` before anything is served. */
class MantadCandidateCommit {
  private readonly lost = Promise.withResolvers<never>()
  private readonly received = new Map<'arm' | 'commit', PromiseWithResolvers<void>>([
    ['arm', Promise.withResolvers<void>()],
    ['commit', Promise.withResolvers<void>()]
  ])
  committed = false

  constructor(
    private readonly txn: string,
    private readonly host: SupervisedProcess
  ) {
    // Every waiter races `lost`; an unobserved rejection must not take the process down first.
    this.lost.promise.catch(() => {})
    host.on('message', this.onMessage)
    host.on('disconnect', this.onDisconnect)
    if (!host.connected) {
      this.abort('channel closed before start')
    }
  }

  private readonly onMessage = (value: unknown): void => {
    const message = parseMantadSupervisorMessage(value, this.txn)
    if (message && message.kind !== 'bound') {
      this.received.get(message.kind)?.resolve()
    }
  }

  private readonly onDisconnect = (): void => this.abort('channel closed')

  abort(reason: string): void {
    this.lost.reject(new MantadSupervisorLostError(reason))
  }

  private async until(kind: 'arm' | 'commit'): Promise<void> {
    const waiter = this.received.get(kind)
    await Promise.race([waiter?.promise, this.lost.promise])
  }

  armed(): Promise<void> {
    return this.until('arm')
  }

  /** Reports the bound endpoint privately, then holds until the supervisor's durable commit. */
  async commit(bound: () => Promise<MantadCandidateBound>): Promise<void> {
    const message: MantadSupervisorMessage = mantadSupervisorMessage(this.txn, {
      kind: 'bound',
      bound: await Promise.race([bound(), this.lost.promise])
    })
    if (this.host.connected) {
      this.host.send?.(message)
    } else {
      this.abort('channel closed before the bound report')
    }
    await this.until('commit')
    this.committed = true
    this.host.off('message', this.onMessage)
  }
}

/** Reads this launch's supervision once, before anything else can inherit the variables. */
export function takeMantadSupervisorChannel(host: SupervisedProcess = process): {
  owned: boolean
  armed: () => Promise<void>
} {
  owned =
    host.env[MANTA_SERVE_SUPERVISOR_IPC_ENV] === MANTAD_SUPERVISOR_IPC_VERSION &&
    typeof host.send === 'function'
  const txn = host.env[MANTA_SERVE_CANDIDATE_TXN_ENV]
  delete host.env[MANTA_SERVE_SUPERVISOR_IPC_ENV]
  delete host.env[MANTA_SERVE_CANDIDATE_TXN_ENV]
  candidate = owned && txn ? new MantadCandidateCommit(txn, host) : null
  return { owned, armed: () => candidate?.armed() ?? Promise.resolve() }
}

/** The supervisor's channel ends this server on disconnect, as the bundled launcher's does. */
export function mantadSupervisorOwnsLifetime(): boolean {
  return owned
}

/** True while a candidate must answer no client and publish nothing. */
export function mantadCandidateUncommitted(): boolean {
  return candidate !== null && !candidate.committed
}

/** Holds a candidate until its commit and returns the health collector readiness must use: the verdict the supervisor judged is reused, so a launch collects health once either way. */
export async function commitMantadCandidateWithHealth(
  collect: () => Promise<MantadCandidateBound['health']>,
  endpoint: () => Omit<MantadCandidateBound, 'health'>
): Promise<() => Promise<MantadCandidateBound['health']>> {
  if (!candidate) {
    return collect
  }
  let health: MantadCandidateBound['health'] | undefined
  await candidate.commit(async () => ({ ...endpoint(), health: (health = await collect()) }))
  return async () => health ?? collect()
}

/** A stop must not wait on a commit that will never come. */
export function abortMantadCandidateCommit(reason: string): void {
  if (candidate && !candidate.committed) {
    candidate.abort(reason)
  }
}
