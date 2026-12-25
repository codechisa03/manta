import { endMantadLaunchBlockStreaksOn } from './mantad-launch-blocked'
import { evaluateMantadActivation, type MantadActivationExpectation } from './mantad-activation-gate'
import {
  mantadLivenessProbeCommand,
  parseMantadLiveness,
  type MantadLaunchSpec,
  type MantadReadinessParse
} from '../install/mantad-remote-launch'
import {
  execMantadRemote,
  launchMantadAndAwaitReadiness,
  type MantadRemoteExecTarget
} from '../install/mantad-remote-runtime-control'
import {
  parseMantadReadinessWaitOutput,
  readMantadReadinessNowCommand
} from '../install/mantad-remote-readiness-wait'
import type { ServeReadiness } from '../../server/serve-readiness'
import { withMantadLogTail } from '../install/mantad-remote-log-tail'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

type MantadReadinessFailureVerdict = 'exited' | 'unverifiable' | 'rejected'

export class MantadActiveReadinessError extends Error {
  constructor(
    readonly verdict: MantadReadinessFailureVerdict,
    message: string
  ) {
    super(message)
    this.name = 'MantadActiveReadinessError'
  }
}

/** A launched mantad that did not publish acceptable readiness; inspection failures stay the base error. */
export class MantadLaunchReadinessError extends MantadActiveReadinessError {
  constructor(
    verdict: MantadReadinessFailureVerdict,
    message: string,
    /** A setup deferral code, when the host proved why the launch failed. */
    readonly code?: string
  ) {
    super(verdict, message)
    this.name = 'MantadLaunchReadinessError'
  }
}

function gatedReadiness(
  parsed: MantadReadinessParse,
  expectation: MantadActivationExpectation,
  label: string
): ServeReadiness {
  const readiness = parsed.state === 'ready' ? parsed.readiness : null
  const verdict = evaluateMantadActivation(readiness, expectation)
  if (verdict.decision === 'reject') {
    throw new MantadActiveReadinessError(
      'rejected',
      `${label} failed its readiness check: ${verdict.reason}`
    )
  }
  if (!readiness) {
    throw new MantadActiveReadinessError(
      'rejected',
      `${label} passed activation without a readiness payload.`
    )
  }
  const coverage = mantadDaemonCoverageRefusal(readiness)
  if (coverage) {
    throw new MantadActiveReadinessError('rejected', `${label} ${coverage}`)
  }
  return readiness
}

/** Require PTY self-test coverage, or handshake on platforms that cannot spawn-probe. Older slots without coverage metadata retain the identity-only gate. */
function mantadDaemonCoverageRefusal(readiness: ServeReadiness): string | null {
  const health = readiness.health
  const coverage = health?.terminalDaemon?.selfTest?.coverage
  if (!health || coverage === undefined || coverage === 'pty-spawn') {
    return null
  }
  if (coverage === 'handshake' && health.platform === 'win32') {
    return null
  }
  return (
    `reported terminal-daemon coverage '${String(coverage)}', which does not prove a PTY can ` +
    `be created on ${health.platform}.`
  )
}

export async function probeActiveMantadReadiness(
  target: MantadRemoteExecTarget & { remoteInstallDir: string },
  expectation: MantadActivationExpectation
): Promise<ServeReadiness> {
  assertActiveMantadLive(
    await execMantadRemote(target, mantadLivenessProbeCommand(target.host, target.remoteInstallDir)),
    expectation
  )
  const readiness = activeMantadReadinessFromOutput(
    target.host,
    await execMantadRemote(
      target,
      readMantadReadinessNowCommand(target.host, target.remoteInstallDir)
    ),
    expectation
  )
  // The active slot is live and ready: an earlier run of launch refusals on this host is over.
  endMantadLaunchBlockStreaksOn(target.conn)
  return readiness
}

/** Throws unless the liveness probe's answer proves the active slot's process is running. */
export function assertActiveMantadLive(
  livenessOutput: string,
  expectation: MantadActivationExpectation
): void {
  const liveness = parseMantadLiveness(livenessOutput)
  if (liveness === 'DEAD') {
    throw new MantadActiveReadinessError(
      'exited',
      `mantad ${expectation.fullVersion} is recorded active but its process has exited.`
    )
  }
  if (liveness === 'NEVER_LAUNCHED') {
    throw new MantadActiveReadinessError(
      'exited',
      `mantad ${expectation.fullVersion} is recorded active but was never started from its install directory.`
    )
  }
  if (liveness !== 'LIVE') {
    throw new MantadActiveReadinessError(
      'unverifiable',
      `mantad ${expectation.fullVersion} process state is unverifiable.`
    )
  }
}

export function activeMantadReadinessFromOutput(
  host: RemoteHostPlatform,
  readinessOutput: string,
  expectation: MantadActivationExpectation
): ServeReadiness {
  return gatedReadiness(
    parseMantadReadinessWaitOutput(host, readinessOutput),
    expectation,
    'The active mantad'
  )
}

/** Accept recovery/rollback launches only when they prove the expected build. */
export async function launchMantadSlotAndAwaitReadiness(
  target: MantadRemoteExecTarget & {
    readinessTimeoutMs?: number
    sleep?: (ms: number) => Promise<void>
  },
  spec: MantadLaunchSpec,
  expectation: MantadActivationExpectation
): Promise<ServeReadiness> {
  const parsed = await launchMantadAndAwaitReadiness(target, spec)
  try {
    return gatedReadiness(parsed, expectation, `mantad ${spec.fullVersion}`)
  } catch (error) {
    if (!(error instanceof MantadActiveReadinessError)) {
      throw error
    }
    const message = await withMantadLogTail(target, spec.remoteInstallDir, error.message)
    throw new MantadLaunchReadinessError(error.verdict, message)
  }
}
