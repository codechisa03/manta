/** Records a supervised Bun server's failures and offers its Node partner in its place. */
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  mantadRuntimePairOf,
  type MantadBunFailure,
  type MantadRuntimeFallbackState
} from '../../../../shared/remote-runtime/mantad-distribution/mantad-runtime-fallback'
import type { MantadPendingActivationIntent } from '../../../../shared/remote-runtime/serve-supervisor/mantad-supervised-update-handoff'
import type { MantadHostTransport } from '../../../../main/managed-server/install/mantad-host-transport'
import {
  computeRemoteInstallDir,
  noteMantadBunFailure,
  MANTAD_INSTALL_MODEL,
  readRemoteMantadBuildHash
} from '../../../../main/managed-server/mantad-serve-update-runtime'
import type { RemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { writePendingMantadActivationIntent } from './serve-mantad-pending-intent'

export type RejectedMantadCandidate = { intent: MantadPendingActivationIntent; reason: string }

type SupervisedBunFailures = {
  note: (
    version: string,
    failure: MantadBunFailure
  ) => Promise<{ state: MantadRuntimeFallbackState; leavesBun: boolean } | null>
  requestNodeCandidate: (rejected: RejectedMantadCandidate) => Promise<boolean>
  /** This run's verdict, only while a full disk keeps it from being saved. */
  unsavedVerdict: () => MantadRuntimeFallbackState['failed']
}

export function trackSupervisedBunFailures(options: {
  userDataPath: string
  conn: MantadHostTransport
  host: RemoteHostPlatform
  log: (line: string) => void
}): SupervisedBunFailures {
  const { userDataPath, conn, host, log } = options
  let unsaved: MantadRuntimeFallbackState | null = null

  const note = async (
    version: string,
    failure: MantadBunFailure
  ): Promise<{ state: MantadRuntimeFallbackState; leavesBun: boolean } | null> => {
    let saved = true
    try {
      const noted = await noteMantadBunFailure(
        { conn, host, remoteHome: userDataPath },
        version,
        failure,
        (error) => {
          saved = false
          log(`[serve] Could not save the server's runtime choice: ${errorMessage(error)}`)
        },
        unsaved
      )
      unsaved = saved ? null : (noted?.state ?? unsaved)
      if (noted?.leavesBun) {
        log(`[serve] Bun server ${version} failed on this host: ${failure.reason}`)
      }
      return noted
    } catch (error) {
      log(`[serve] Could not read the server's runtime choice: ${errorMessage(error)}`)
      return null
    }
  }

  /** The update itself is still wanted, so the same version's Node build is tried before the old one restarts. */
  const requestNodeCandidate = async (rejected: RejectedMantadCandidate): Promise<boolean> => {
    const { intent, reason } = rejected
    const noted = await note(intent.candidateVersion, { kind: 'conclusive', reason })
    const pair = noted && mantadRuntimePairOf(noted.state, intent.candidateVersion)
    if (!pair) {
      return false
    }
    try {
      const nodeDir = computeRemoteInstallDir(MANTAD_INSTALL_MODEL, userDataPath, pair.node)
      const buildHash = await readRemoteMantadBuildHash({ conn, host }, nodeDir)
      await writePendingMantadActivationIntent(userDataPath, {
        ...intent,
        candidateVersion: pair.node,
        buildHash
      })
      return true
    } catch (error) {
      log(`[serve] Node server ${pair.node} could not be tried: ${errorMessage(error)}`)
      return false
    }
  }

  return { note, requestNodeCandidate, unsavedVerdict: () => unsaved?.failed ?? null }
}
