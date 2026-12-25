/** Open a temporary bridge for incumbent census before activation. Unproven state is unverifiable, never zero; WSL has no standing deploy tunnel. */
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { MANTAD_MANAGED_REMOTE_PORT } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import {
  type MantadTerminalCensus,
  UNVERIFIABLE_MANTAD_TERMINAL_CENSUS
} from '../../../shared/remote-runtime/mantad-lifecycle/mantad-terminal-census'
import type { ServeReadiness } from '../../server/serve-readiness'
import { probeActiveMantadReadiness } from '../../managed-server/activation/mantad-active-readiness'
import { mantadBoundPort } from '../../managed-server/lifecycle/mantad-managed-bound-port'
import { managedMantadInstallDir } from '../../managed-server/lifecycle/mantad-managed-runtime-context'
import { wakeStoppedManagedMantad } from '../../managed-server/lifecycle/mantad-managed-wake'
import type { MantadRemoteContext } from '../../managed-server/install/mantad-remote-context'
import {
  slotProvenStopped,
  type MantadSlotOptions
} from '../../managed-server/activation/mantad-recovery-slot'
import { errorMessage } from '../../../shared/errors/error-message'
import { readRemoteMantadBuildHash } from '../../managed-server/install/mantad-remote-build-hash'
import {
  requestMantadTerminalCensus,
  type MantadTerminalCensusRequestOptions
} from '../../managed-server/lifecycle/mantad-terminal-census-client'
import { updateTerminalCounts } from '../../managed-server/activation/mantad-fenced-stop'
import { tunneledMantadPairingCode } from '../../managed-server/lifecycle/mantad-tunneled-pairing'
import type { StartedPortForward } from '../../ssh/port-forwarding/ssh-port-forward-provider'
import type { MantadHostTransport } from '../../managed-server/install/mantad-host-transport'
import type { WslMantadHostTarget } from './wsl-mantad-host-target'
import { listenWslMantadStdioBridge } from './wsl-mantad-stdio-bridge'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import {
  mantadLaunchBlockedCause,
  type MantadLaunchBlockedError
} from '../../managed-server/activation/mantad-launch-blocked'

export type WslMantadIncumbent = {
  census: MantadTerminalCensus
  /** The incumbent's proven readiness; null when it could not be started or proven. */
  readiness: ServeReadiness | null
  /** Recount without wake and close terminal admission before activation stops the incumbent; unreadable never means zero. */
  recount: (admissionFenceId?: string) => Promise<MantadTerminalCensus>
  /** Reopens the admission `recount` closed, when the incumbent keeps running. */
  releaseAdmission: (admissionFenceId?: string) => Promise<void>
  /** The slot guard refused to start the incumbent; an update deferred over it carries this. */
  launchBlocked?: MantadLaunchBlockedError
}

type IncumbentArgs = {
  context: MantadRemoteContext<WslMantadHostTarget>
  slot: MantadSlotOptions
  /** This desktop's enrolled pairing; null before its first pairing. */
  paired?: PairingOffer | null
  /** The staged candidate, whose runtime can read owner records if the incumbent's broke (#52171). */
  candidateVersion?: string
  assessChatRestart?: boolean
}

const UNREADABLE: WslMantadIncumbent = {
  census: UNVERIFIABLE_MANTAD_TERMINAL_CENSUS,
  readiness: null,
  recount: async () => UNVERIFIABLE_MANTAD_TERMINAL_CENSUS,
  releaseAdmission: async () => {}
}

/** An incumbent never woken has no daemon to ask; say which check stopped it, not that the daemon was silent. */
function unreadableBecause(
  because: string,
  launchBlocked?: MantadLaunchBlockedError
): WslMantadIncumbent {
  const census = {
    ...UNVERIFIABLE_MANTAD_TERMINAL_CENSUS,
    unansweredBecause: because
  }
  return {
    ...UNREADABLE,
    census,
    recount: async () => census,
    ...(launchBlocked ? { launchBlocked } : {})
  }
}

function wakeBlockedReason(
  wake: Awaited<ReturnType<typeof wakeStoppedManagedMantad>>,
  version: string
): string | null {
  if (wake.outcome === 'unverifiable') {
    return (
      `Manta could not tell whether mantad ${version} is still running on the host: its PID ` +
      'check was inconclusive, or another process still runs that build.'
    )
  }
  if (wake.outcome === 'fenced') {
    return 'Another launch or update holds the activation lock on the host.'
  }
  return wake.outcome === 'recovery-refused' ? wake.reason : null
}

export type WslMantadIncumbentDependencies = {
  wake: typeof wakeStoppedManagedMantad
  probe: typeof probeActiveMantadReadiness
  readBuildHash: typeof readRemoteMantadBuildHash
  listen: (
    transport: MantadHostTransport,
    remotePort: number,
    target: WslMantadHostTarget
  ) => Promise<StartedPortForward>
  census: typeof requestMantadTerminalCensus
  provenStopped: typeof slotProvenStopped
}

const DEFAULT_DEPENDENCIES: WslMantadIncumbentDependencies = {
  wake: wakeStoppedManagedMantad,
  probe: probeActiveMantadReadiness,
  readBuildHash: readRemoteMantadBuildHash,
  listen: (transport, remotePort, target) =>
    listenWslMantadStdioBridge(transport, {
      environmentId: target.id,
      distro: target.distro,
      remotePort,
      localPort: 0,
      label: `Manta server in WSL: ${target.label} (update check)`
    }),
  census: requestMantadTerminalCensus,
  provenStopped: slotProvenStopped
}

/** Wake reboot/idle-stopped incumbent, census its daemon, then close the temporary bridge before returning. */
export async function readWslMantadIncumbent(
  args: IncumbentArgs,
  dependencies: WslMantadIncumbentDependencies = DEFAULT_DEPENDENCIES
): Promise<WslMantadIncumbent> {
  const record = args.context.activationRecord
  const activatedAt = record.activatedAt ? Date.parse(record.activatedAt) : Number.NaN
  if (!record.active || !Number.isFinite(activatedAt) || activatedAt < 0) {
    return UNREADABLE
  }
  let readiness: ServeReadiness
  try {
    const wake = await dependencies.wake(args.slot)
    if (wake.outcome === 'started') {
      readiness = wake.readiness
    } else if (wake.outcome === 'serving') {
      const remoteInstallDir = managedMantadInstallDir(args.context, record.active)
      readiness = await dependencies.probe(
        { ...args.slot, remoteInstallDir },
        {
          buildHash: await dependencies.readBuildHash(args.slot, remoteInstallDir),
          fullVersion: record.active
        }
      )
    } else {
      const because = wakeBlockedReason(wake, record.active)
      const launchBlocked = wake.outcome === 'recovery-refused' ? wake.launchBlocked : undefined
      return because ? unreadableBecause(because, launchBlocked) : UNREADABLE
    }
  } catch (error) {
    return await stoppedIncumbent(args, record.active, error, dependencies)
  }
  const counts = updateTerminalCounts((options) =>
    countIncumbentTerminals(args, readiness, activatedAt, dependencies, {
      ...options,
      assessChatRestart: args.assessChatRestart && options.closeAdmissionForMs !== 0
    })
  )
  return {
    census: await counts.countFirst(),
    readiness,
    recount: counts.recountCensus,
    releaseAdmission: counts.releaseIncumbentAdmission
  }
}

/** A failed wake may leave the incumbent proven dead (#52171); then only daemons, which the candidate probes, can hold terminals. */
async function stoppedIncumbent(
  args: IncumbentArgs,
  version: string,
  error: unknown,
  dependencies: WslMantadIncumbentDependencies
): Promise<WslMantadIncumbent> {
  const remoteDir = managedMantadInstallDir(args.context, version)
  // A live data-root owner (e.g. mantad_instance_lock_held) means the incumbent survived its PID record.
  const fallback = args.candidateVersion
    ? [managedMantadInstallDir(args.context, args.candidateVersion)]
    : []
  const provenStopped = (): Promise<boolean> =>
    dependencies.provenStopped(args.slot, remoteDir, fallback)
  // A guard refusal already says the server did not start, and why, in full. Kept even when the
  // slot can't be proven stopped (another uid's server on the data root), so the deferral holds.
  const launchBlocked = mantadLaunchBlockedCause(error)
  const unproven = launchBlocked
    ? unreadableBecause(launchBlocked.message, launchBlocked)
    : UNREADABLE
  try {
    if (!(await provenStopped())) {
      return unproven
    }
  } catch {
    return unproven
  }
  const census: MantadTerminalCensus = {
    ...UNVERIFIABLE_MANTAD_TERMINAL_CENSUS,
    inProcessSessions: 0,
    incumbentStopped: true,
    unansweredBecause: launchBlocked
      ? launchBlocked.message
      : `mantad ${version} is not running and could not be started: ${launchFailureSummary(error)}`
  }
  return {
    census,
    ...(launchBlocked ? { launchBlocked } : {}),
    readiness: null,
    // The activation recounts under its fence; another client may have started the slot since.
    recount: async () =>
      (await provenStopped().catch(() => false)) ? census : UNVERIFIABLE_MANTAD_TERMINAL_CENSUS,
    releaseAdmission: async () => {}
  }
}

const LAUNCH_FAILURE_SUMMARY_MAX_CHARS = 240

/** The deferral reason reaches the UI; keep the first line, never the appended mantad.log tail. */
export function launchFailureSummary(error: unknown): string {
  const first = errorMessage(error).split(/\r?\n/u)[0]?.trim() ?? ''
  return first.length > LAUNCH_FAILURE_SUMMARY_MAX_CHARS
    ? `${sliceAtCodeUnitLimit(first, LAUNCH_FAILURE_SUMMARY_MAX_CHARS - 1)}…`
    : first
}

async function countIncumbentTerminals(
  args: IncumbentArgs,
  readiness: ServeReadiness,
  activatedAt: number,
  dependencies: WslMantadIncumbentDependencies,
  options: MantadTerminalCensusRequestOptions
): Promise<MantadTerminalCensus> {
  let forward: StartedPortForward | null = null
  try {
    forward = await dependencies.listen(
      args.slot.conn,
      mantadBoundPort(readiness) ?? MANTAD_MANAGED_REMOTE_PORT,
      args.context.target
    )
    // Use enrolled grants; startup offers would enroll a fresh device on every census.
    const offer = parsePairingCode(
      tunneledMantadPairingCode(readiness, forward.entry.localPort, args.paired)
    )
    if (!offer) {
      return UNVERIFIABLE_MANTAD_TERMINAL_CENSUS
    }
    return await dependencies.census(
      pairedRuntimeConnectionFromOffer(offer),
      activatedAt,
      undefined,
      options
    )
  } catch {
    return UNVERIFIABLE_MANTAD_TERMINAL_CENSUS
  } finally {
    await forward?.close().catch(() => {})
  }
}
