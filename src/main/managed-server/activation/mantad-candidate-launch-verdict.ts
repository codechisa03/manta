import { evaluateMantadActivation, type MantadActivationVerdict } from './mantad-activation-gate'
import { mantadActivationTransactionRoot } from './mantad-activation-transaction'
import type { MantadReadinessParse } from '../install/mantad-remote-launch'
import {
  launchMantadAndAwaitReadiness,
  type MantadLaunchOwnership,
  type MantadRemoteExecTarget
} from '../install/mantad-remote-runtime-control'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'

type CandidateLaunchTarget = Parameters<typeof launchMantadAndAwaitReadiness>[0] &
  MantadRemoteExecTarget & {
    remoteHome: string
    nodePath: string
    userDataDir: string
    bindHost: string
    port: number
  }

/** Rethrow unconfirmed SSH cleanup: it provides no candidate evidence and must never mean rejection. */
export async function launchAndJudgeMantadSlot(
  options: CandidateLaunchTarget,
  slot: { remoteInstallDir: string; fullVersion: string; buildHash: string }
): Promise<{
  verdict: MantadActivationVerdict
  launchError: unknown
  launchOwnership: MantadLaunchOwnership
  launchSpawnedPid: number | null
}> {
  let parsed: MantadReadinessParse | null = null
  let launchError: unknown
  let launchOwnership: MantadLaunchOwnership = 'blocked'
  let launchSpawnedPid: number | null = null
  try {
    const result = await launchMantadAndAwaitReadiness(
      {
        ...options,
        onLaunchOwnership: (ownership, spawnedPid) => {
          launchOwnership = ownership
          launchSpawnedPid = spawnedPid ?? null
        }
      },
      {
        remoteInstallDir: slot.remoteInstallDir,
        nodePath: options.nodePath,
        fullVersion: slot.fullVersion,
        userDataDir: options.userDataDir,
        bindHost: options.bindHost,
        port: options.port,
        activationRoot: mantadActivationTransactionRoot(options.host, options.remoteHome)
      }
    )
    parsed = result
    if (result.reusedIncumbent === true) {
      launchOwnership = 'reused'
      launchSpawnedPid = null
    }
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    launchError = error
  }
  const verdict = evaluateMantadActivation(parsed?.state === 'ready' ? parsed.readiness : null, {
    buildHash: slot.buildHash,
    fullVersion: slot.fullVersion
  })
  return { verdict, launchError, launchOwnership, launchSpawnedPid }
}
