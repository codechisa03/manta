/** Only positive host evidence proves slot exit. Unanswered probes stay unverifiable and never authorize starting a second slot. */
import type { ServeReadiness } from '../../server/serve-readiness'
import type { MantadActivationExpectation } from './mantad-activation-gate'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import { MANTAD_INSTALL_MODEL } from '../install/remote-install-model'
import { computeRemoteInstallDir } from '../install/remote-versioned-install'
import { readRemoteMantadBuildHash } from '../install/mantad-remote-build-hash'
import {
  launchMantadSlotAndAwaitReadiness,
  MantadActiveReadinessError,
  MantadLaunchReadinessError,
  probeActiveMantadReadiness
} from './mantad-active-readiness'
import {
  mantadLivenessProbeCommand,
  mantadLivenessProvenExited,
  parseMantadLiveness,
  type MantadLiveness
} from '../install/mantad-remote-launch'
import {
  parseMantadStopOutcome,
  stopMantadCommand,
  type MantadStopOutcome
} from '../install/mantad-remote-process-control'
import {
  execMantadRemote,
  type MantadRemoteExecTarget
} from '../install/mantad-remote-runtime-control'
import { mantadActivationTransactionRoot } from './mantad-activation-transaction'
import { heldDataRootOwnerFromMantadLog } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-startup-failure'
import {
  initialMantadActivationAdmissionCommand,
  parseInitialMantadActivationAdmission,
  type MantadInitialActivationAdmission
} from './mantad-initial-activation-admission'

export const MANTAD_SLOT_STOP_WAIT_SECONDS = 20

export type MantadSlotOptions = MantadRemoteExecTarget & {
  remoteHome: string
  /** Host Node for legacy slots only; a slot's own runtime marker wins. */
  nodePath: string
  userDataDir: string
  bindHost: string
  port: number
  readinessTimeoutMs?: number
  sleep?: (ms: number) => Promise<void>
}

export type MantadSlotIdentity = { version: string; remoteDir: string; buildHash: string }

function expectation(identity: MantadSlotIdentity): MantadActivationExpectation {
  return { buildHash: identity.buildHash, fullVersion: identity.version }
}

export function mantadSlotDir(options: MantadSlotOptions, version: string): string {
  return computeRemoteInstallDir(MANTAD_INSTALL_MODEL, options.remoteHome, version)
}

/** Hash installed bytes so readiness must prove the same build. */
export async function resolveMantadSlotIdentity(
  options: MantadSlotOptions,
  version: string
): Promise<MantadSlotIdentity> {
  const remoteDir = mantadSlotDir(options, version)
  return { version, remoteDir, buildHash: await readRemoteMantadBuildHash(options, remoteDir) }
}

export async function launchMantadSlot(
  options: MantadSlotOptions,
  identity: MantadSlotIdentity
): Promise<ServeReadiness> {
  try {
    return await launchMantadSlotAndAwaitReadiness(
      options,
      {
        remoteInstallDir: identity.remoteDir,
        nodePath: options.nodePath,
        fullVersion: identity.version,
        userDataDir: options.userDataDir,
        bindHost: options.bindHost,
        port: options.port,
        // Every SSH launch is client-managed, so every one may idle out and be woken on connect.
        activationRoot: mantadActivationTransactionRoot(options.host, options.remoteHome)
      },
      expectation(identity)
    )
  } catch (error) {
    throw await withHeldDataRootCode(options, identity, error)
  }
}

/** Proves the slot serves, starting it only on proven exit. */
export async function ensureMantadSlotServing(
  options: MantadSlotOptions,
  identity: MantadSlotIdentity
): Promise<ServeReadiness> {
  const liveness = parseMantadLiveness(
    await execMantadRemote(options, mantadLivenessProbeCommand(options.host, identity.remoteDir))
  )
  if (liveness === 'LIVE') {
    return probeActiveMantadReadiness(
      { ...options, remoteInstallDir: identity.remoteDir },
      expectation(identity)
    )
  }
  if (!mantadLivenessProvenExited(liveness)) {
    throw new MantadActiveReadinessError(
      'unverifiable',
      `mantad ${identity.version} process state is unverifiable.`
    )
  }
  return await launchMantadSlot(options, identity)
}

/** mantad refused the data root to a live owner that still holds it, so retrying cannot succeed. Usually one this app didn't start; an orphan of ours is stopped the same way. */
async function withHeldDataRootCode(
  options: MantadSlotOptions,
  identity: MantadSlotIdentity,
  error: unknown
): Promise<unknown> {
  if (!(error instanceof MantadLaunchReadinessError)) {
    return error
  }
  const owner = heldDataRootOwnerFromMantadLog(error.message)
  if (!owner) {
    return error
  }
  try {
    // mantad.log is append-only, so the refusal may predate this launch; the owner it named must still be live
    // with the same start timestamp so a recycled decimal PID cannot be misattributed.
    const admission = await dataRootOwnerAdmission(options, identity.remoteDir)
    if (admission.decision !== 'defer' || admission.livePid !== owner.pid) {
      return error
    }
    if (owner.startedAt !== null && admission.liveStartedAt !== owner.startedAt) {
      return error
    }
    return new MantadLaunchReadinessError(error.verdict, error.message, admission.code)
  } catch {
    return error
  }
}

/** `justLaunched` only for a slot this run started; otherwise the readiness PID must agree. */
export async function stopMantadSlot(
  options: MantadSlotOptions,
  remoteDir: string,
  justLaunched: boolean,
  expectedPid?: number
): Promise<MantadStopOutcome> {
  return parseMantadStopOutcome(
    await execMantadRemote(
      options,
      stopMantadCommand(
        options.host,
        remoteDir,
        justLaunched
          ? {
              waitSeconds: MANTAD_SLOT_STOP_WAIT_SECONDS,
              justLaunched: true,
              nodePath: options.nodePath,
              ...(expectedPid !== undefined ? { expectedPid } : {})
            }
          : { waitSeconds: MANTAD_SLOT_STOP_WAIT_SECONDS, nodePath: options.nodePath }
      )
    )
  )
}

/** Kills a Bun server that outlasts its stop, once the host shows the PID still runs this slot; never a Node one. */
export async function stopMantadSlotKillingStuckBun(
  options: MantadSlotOptions,
  remoteDir: string,
  expectedPid: number | undefined
): Promise<MantadStopOutcome> {
  const stopped = await stopMantadSlot(options, remoteDir, true, expectedPid)
  if (stopped !== 'still-running' || expectedPid === undefined || options.host.os !== 'linux') {
    return stopped
  }
  // Its own command: one that waited out the stop first could reach the exec timeout.
  return parseMantadStopOutcome(
    await execMantadRemote(
      options,
      stopMantadCommand(options.host, remoteDir, {
        waitSeconds: 0,
        justLaunched: true,
        expectedPid,
        nodePath: options.nodePath,
        killBunAfterWait: true
      })
    )
  )
}

type MantadSlotQuiescence = 'exited' | 'other-slot-serving'

/** Prove candidate exit before replacing state and rule out another running slot, unless it already serves. Missing PID files prove nothing: SSH may drop after nohup but before $! is recorded, so inspect data-root ownership. */
export async function quiesceInterruptedMantadSlot(
  options: MantadSlotOptions,
  /** `null` when nothing was launched, so only `otherSlot` needs ruling out. */
  version: string | null,
  otherSlot: MantadSlotIdentity | null
): Promise<MantadSlotQuiescence> {
  const remoteDir = version === null ? null : mantadSlotDir(options, version)
  const stopped =
    remoteDir === null ? 'already-exited' : await stopMantadSlot(options, remoteDir, false)
  let exited = stopped === 'stopped' || stopped === 'already-exited'
  if ((stopped === 'unknown' || stopped === 'unconfirmed') && remoteDir !== null) {
    // No verified answer, e.g. the slot died before readiness; liveness decides.
    exited = mantadLivenessProvenExited(await slotLiveness(options, remoteDir))
  }
  if (otherSlot) {
    const other = await slotLiveness(options, otherSlot.remoteDir)
    if (other === 'LIVE' && (exited || stopped === 'no-pid')) {
      // The serving slot holds the instance lock, so a PID-less launch cannot own the state.
      await probeActiveMantadReadiness(
        { ...options, remoteInstallDir: otherSlot.remoteDir },
        expectation(otherSlot)
      )
      return 'other-slot-serving'
    }
    if (!mantadLivenessProvenExited(other)) {
      throw new MantadActiveReadinessError(
        'unverifiable',
        `mantad ${version ?? 'candidate'} (${stopped}) and ${otherSlot.version} (${other}) cannot both be ` +
          'ruled out as owners of the shared state; it was not replaced.'
      )
    }
  }
  if (!exited && stopped === 'no-pid' && remoteDir !== null) {
    // The launched slot's own runtime may be what broke, so the other slot's can answer instead.
    const runtimeDirs = [remoteDir, ...(otherSlot ? [otherSlot.remoteDir] : [])]
    exited = await dataRootOwnersClear(options, runtimeDirs)
  }
  if (!exited) {
    throw new MantadActiveReadinessError(
      'unverifiable',
      `mantad ${version ?? 'candidate'} could not be confirmed stopped (${stopped}); replacing its state would be unsafe.`
    )
  }
  return 'exited'
}

export async function dataRootOwnerAdmission(
  options: MantadSlotOptions,
  remoteDir: string
): Promise<MantadInitialActivationAdmission> {
  return parseInitialMantadActivationAdmission(
    await execMantadRemote(
      options,
      initialMantadActivationAdmissionCommand(
        options.host,
        options.userDataDir,
        remoteDir,
        options.nodePath
      )
    )
  )
}

/** A dead `.mantad-pid` can name an older launcher's shell; the data-root owner records must be clear too. */
export async function slotProvenStopped(
  options: MantadSlotOptions,
  remoteDir: string,
  /** Slots whose runtime may read the owner records when this slot's own runtime is what broke. */
  fallbackRuntimeDirs: readonly string[] = [],
  ownRuntimeAnswers = true
): Promise<boolean> {
  if (!mantadLivenessProvenExited(await slotLiveness(options, remoteDir))) {
    return false
  }
  return dataRootOwnersClear(
    options,
    ownRuntimeAnswers || fallbackRuntimeDirs.length === 0
      ? [remoteDir, ...fallbackRuntimeDirs]
      : fallbackRuntimeDirs
  )
}

async function dataRootOwnersClear(
  options: MantadSlotOptions,
  runtimeDirs: readonly string[]
): Promise<boolean> {
  for (const dir of runtimeDirs) {
    const output = await execMantadRemote(
      options,
      initialMantadActivationAdmissionCommand(
        options.host,
        options.userDataDir,
        dir,
        options.nodePath
      )
    ).catch((error: unknown) => {
      // A runtime that exits non-zero answered nothing; a dropped SSH command proves nothing either way.
      if (isUnconfirmedSshCommandTermination(error)) {
        throw error
      }
      return ''
    })
    // Any runtime reads the same owner records; only a silent one (it could not start) tries the next.
    if (/^(CLEAR|LIVE |UNVERIFIABLE )/mu.test(output)) {
      return parseInitialMantadActivationAdmission(output).decision === 'proceed'
    }
  }
  return false
}

export async function slotLiveness(
  options: MantadSlotOptions,
  remoteDir: string
): Promise<MantadLiveness> {
  return parseMantadLiveness(
    await execMantadRemote(options, mantadLivenessProbeCommand(options.host, remoteDir))
  )
}
