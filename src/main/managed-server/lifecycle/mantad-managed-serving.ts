// Restart only proven-stopped slots; unverifiable serving state never proves terminal exit.
import { endMantadLaunchBlockStreaksOn } from '../activation/mantad-launch-blocked'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { errorMessage } from '../../../shared/errors/error-message'
import { mantadBoundPort } from './mantad-managed-bound-port'
import type { MantadSlotOptions } from '../activation/mantad-recovery-slot'
import { managedMantadSlot } from './mantad-managed-runtime-context'
import { resolveMantadRemoteContext } from '../install/mantad-remote-context'
import type { MantadHostTransport } from '../install/mantad-host-transport'
import {
  getManagedMantadCrashLoopBrake,
  wakeManagedMantadUnlessCrashLooping
} from './mantad-managed-crash-loop'
import { getManagedMantadStartListener } from './mantad-managed-start-listener'
import { onForgetManagedMantadAutomaticFailures } from './mantad-managed-loaded-state'

export type MantadManagedServing =
  | { state: 'serving' }
  /** Forwards must follow the restarted server's bound port. */
  | { state: 'started'; boundPort: number | null }
  | { state: 'unverifiable'; detail: string }

export type MantadManagedServingInput = {
  environment: KnownRuntimeEnvironment
  target: SshTarget
  connection: MantadHostTransport
  remotePort: number
  probe: (environment: KnownRuntimeEnvironment, timeoutMs: number) => Promise<boolean>
  answeredAt?: (environmentId: string) => number | null
}

export const MANAGED_MANTAD_FENCED_DETAIL =
  'An update, rollback or recovery holds this host; it was not started.'

export const MANAGED_MANTAD_NOT_ACTIVATED_DETAIL = 'This host has no activated Manta server to start.'

const PROBE_TIMEOUT_MS = 5_000
// Share connect/tunnel verdicts only for the same transport and port; reboots/rebinds need fresh checks.
const VERDICT_REUSE_MS = 5_000
// Recent control-socket pongs prove serving; stop/reboot/rebind closes that socket.
const LIVE_ANSWER_PROOF_MS = 20_000

type ServingTransport = { connection: MantadHostTransport; generation: number; remotePort: number }
// Reconnected transports need fresh checks instead of inheriting dropped-connection failures.
type ServingCheck = ServingTransport & { check: Promise<MantadManagedServing>; settledAt?: number }
const checks = new Map<string, ServingCheck>()

function sameTransport(a: ServingTransport, b: ServingTransport): boolean {
  return (
    a.connection === b.connection && a.generation === b.generation && a.remotePort === b.remotePort
  )
}
export function ensureManagedMantadServing(
  input: MantadManagedServingInput,
  now: () => number = Date.now
): Promise<MantadManagedServing> {
  const id = input.environment.id
  const transport: ServingTransport = {
    connection: input.connection,
    generation: input.connection.getConnectGeneration(),
    remotePort: input.remotePort
  }
  const entry = checks.get(id)
  if (
    entry &&
    sameTransport(entry, transport) &&
    (entry.settledAt === undefined || now() - entry.settledAt < VERDICT_REUSE_MS)
  ) {
    return entry.check
  }
  const answeredAt = input.answeredAt?.(id) ?? null
  const answerAge = answeredAt === null ? null : now() - answeredAt
  // Clock rollback must not extend the proof window.
  if (
    answeredAt !== null &&
    answerAge !== null &&
    answerAge >= 0 &&
    answerAge < LIVE_ANSWER_PROOF_MS
  ) {
    getManagedMantadCrashLoopBrake().noteServing(id, answeredAt)
    endMantadLaunchBlockStreaksOn(transport.connection)
    return Promise.resolve({ state: 'serving' })
  }
  const next: ServingCheck = { ...transport, check: checkAndStart(input) }
  checks.set(id, next)
  void next.check.then(
    () => {
      next.settledAt = now()
    },
    () => {
      next.settledAt = -Infinity
    }
  )
  return next.check
}

/** An explicit Connect must not reuse a cached verdict from before it. */
export function forgetManagedMantadServingVerdict(environmentId: string): void {
  checks.delete(environmentId)
}

onForgetManagedMantadAutomaticFailures((_userDataPath, environmentId) =>
  forgetManagedMantadServingVerdict(environmentId)
)

async function checkAndStart(input: MantadManagedServingInput): Promise<MantadManagedServing> {
  if (await input.probe(input.environment, PROBE_TIMEOUT_MS)) {
    getManagedMantadCrashLoopBrake().noteServing(input.environment.id)
    endMantadLaunchBlockStreaksOn(input.connection)
    return { state: 'serving' }
  }
  let starting = false
  // Braked hosts publish why they were not started.
  const braked = getManagedMantadCrashLoopBrake().engaged(input.environment.id)
  const serving = await wakeIfStopped(input, () => {
    starting = true
    getManagedMantadStartListener()?.starting(input.target)
  })
  if (starting || braked) {
    getManagedMantadStartListener()?.settled(input.target, input.environment.id, serving)
  }
  return serving
}

async function wakeIfStopped(
  input: MantadManagedServingInput,
  onStarting: () => void
): Promise<MantadManagedServing> {
  const label = input.target.label
  try {
    const context = await resolveMantadRemoteContext(input.target, input.connection)
    const wake = await wakeManagedMantadUnlessCrashLooping(
      input.environment.id,
      label,
      managedMantadSlot(context, input.remotePort),
      onStarting
    )
    if (wake.outcome === 'crash-loop') {
      return { state: 'unverifiable', detail: wake.detail }
    }
    if (wake.outcome === 'started') {
      const idle = wake.readiness.health?.previousIdleStop
      const cause = idle
        ? `it had stopped after idling at ${idle.stoppedAt}`
        : 'it had stopped without an idle-stop record (crash, signal or host restart)'
      console.info(`[ssh] Started the managed Manta server on ${label}; ${cause}.`)
      return { state: 'started', boundPort: mantadBoundPort(wake.readiness) }
    }
    // A live unanswered process may still be starting; never restart it.
    if (wake.outcome === 'serving') {
      // A live PID alone does not prove the server answers.
      if (await input.probe(input.environment, PROBE_TIMEOUT_MS)) {
        getManagedMantadCrashLoopBrake().noteServing(input.environment.id)
        endMantadLaunchBlockStreaksOn(input.connection)
        return { state: 'serving' }
      }
      if (await leaveSilentBunServer(managedMantadSlot(context, input.remotePort), label)) {
        return await wakeIfStopped(input, onStarting)
      }
      const detail = 'This host’s Manta server process is live but is not answering.'
      console.warn(`[ssh] The managed Manta server on ${label} is not answering: ${detail}`)
      return { state: 'unverifiable', detail }
    }
    const detail = wake.outcome === 'recovery-refused' ? wake.reason : wakeRefusal(wake.outcome)
    console.warn(`[ssh] The managed Manta server on ${label} is not answering: ${detail}`)
    return { state: 'unverifiable', detail }
  } catch (error) {
    console.warn(`[ssh] Could not start the managed Manta server on ${label}:`, error)
    return { state: 'unverifiable', detail: errorMessage(error) }
  }
}

async function leaveSilentBunServer(slot: MantadSlotOptions, label: string): Promise<boolean> {
  try {
    const { leaveFailedBunServer } = await import('./mantad-bun-departure')
    const left = await leaveFailedBunServer(slot, {
      reason: 'It was running but stopped answering.',
      silent: true
    })
    if (left) {
      console.warn(`[ssh] The Bun server on ${label} stopped answering; running the Node server.`)
    }
    return left
  } catch (error) {
    console.warn(`[ssh] Could not move ${label} to its Node server:`, error)
    return false
  }
}

function wakeRefusal(outcome: 'not-activated' | 'unverifiable' | 'fenced'): string {
  switch (outcome) {
    case 'fenced':
      return MANAGED_MANTAD_FENCED_DETAIL
    case 'not-activated':
      return MANAGED_MANTAD_NOT_ACTIVATED_DETAIL
    case 'unverifiable':
      return 'Whether the server process is still running could not be proven, so it was not started.'
  }
}
