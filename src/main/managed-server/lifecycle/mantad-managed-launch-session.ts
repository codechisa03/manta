import type { MantadManagedRestartResult } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import {
  mantadLaunchSshSessionProbeCommand,
  parseMantadLaunchSshSession,
  recordsMantadLaunchSshSession,
  type MantadLaunchSshSession
} from '../install/mantad-launch-ssh-session'
import { withManagedMantadLifecycle } from './mantad-managed-lifecycle'
import {
  managedMantadInstallDir,
  managedMantadSlot,
  requireManagedMantadEnvironment,
  requireManagedMantadInfrastructure,
  resolveLinkedMantadContext
} from './mantad-managed-runtime-context'
import { resolveMantadRemoteContext } from '../install/mantad-remote-context'

import { rebuildMantadManagedTunnel } from './mantad-managed-tunnel'
import { wakeStoppedManagedMantad } from './mantad-managed-wake'
import { mantadSlotDir } from '../activation/mantad-recovery-slot'
import { execMantadRemote } from '../install/mantad-remote-runtime-control'
import { collectManagedTerminalCensus } from './mantad-terminal-census-client'
import { updateTerminalCounts } from '../activation/mantad-fenced-stop'
import { stopIdleMantadForRestart } from './mantad-idle-restart-stop'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

export async function readManagedMantadLaunchSshSession(
  userDataPath: string,
  environmentId: string
): Promise<MantadLaunchSshSession> {
  const { deployment } = await requireManagedMantadEnvironment(userDataPath, environmentId)
  const { connectionManager, targetStore } = requireManagedMantadInfrastructure()
  const target = targetStore.getTarget(deployment.sshTargetId)
  // Background checks must not reconnect hosts the user left.
  const connection =
    target && connectionManager.getState(target.id)?.status === 'connected'
      ? (connectionManager.getConnection(target.id) ?? null)
      : null
  if (!target || !connection) {
    return 'unverifiable'
  }
  const context = await resolveMantadRemoteContext(target, connection)
  if (!recordsMantadLaunchSshSession(context.host)) {
    return 'not-applicable'
  }
  const active = context.activationRecord.active
  if (!active) {
    return 'not-recorded'
  }
  return parseMantadLaunchSshSession(
    await execMantadRemote(
      { conn: context.connection, host: context.host },
      mantadLaunchSshSessionProbeCommand(
        context.host,
        managedMantadInstallDir(context, active),
        context.userDataDir
      )
    )
  )
}

/** Restart only without terminals: surviving daemons retain the old SSH-session attribution. */
export async function restartManagedMantadEnvironment(
  userDataPath: string,
  selector: string
): Promise<MantadManagedRestartResult> {
  return await withManagedMantadLifecycle(
    userDataPath,
    selector,
    async ({ environment, deployment }) => {
      const context = await resolveLinkedMantadContext(environment, deployment)
      if (!context.activationRecord.active) {
        const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
        return {
          outcome: 'not-restarted',
          reason: translate(
            'settings.recoverServer.errors.noActivatedServer',
            'This host has no activated Manta server.'
          )
        }
      }
      const counts = updateTerminalCounts((options) =>
        collectManagedTerminalCensus(
          userDataPath,
          environment,
          context.activationRecord,
          undefined,
          options
        )
      )
      // Reject live terminals before waiting for the host lock.
      const census = await counts.countFirst()
      if (census.liveSessions !== 0) {
        return {
          outcome: 'terminals-running',
          liveSessions: census.liveSessions,
          liveRelays: census.liveRelays
        }
      }
      const slot = managedMantadSlot(context, deployment.remotePort)
      const stopped = await stopIdleMantadForRestart(slot, counts)
      if (stopped.state === 'terminals-running') {
        return {
          outcome: 'terminals-running',
          liveSessions: stopped.liveSessions,
          liveRelays: stopped.liveRelays
        }
      }
      if (stopped.state === 'kept') {
        return { outcome: 'not-restarted', reason: stopped.reason }
      }
      // Wake even when daemon retirement failed: the stopped server cannot serve clients.
      const wake = await wakeStoppedManagedMantad(slot)
      if (wake.outcome !== 'started' && wake.outcome !== 'serving') {
        const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
        return {
          outcome: 'not-restarted',
          reason:
            wake.outcome === 'recovery-refused'
              ? wake.reason
              : translate(
                  'settings.recoverServer.errors.stoppedButDidNotStart',
                  'This host’s Manta server stopped but did not start again ({{outcome}}); reconnect to start it.',
                  { outcome: wake.outcome }
                )
        }
      }
      // Restart may bind a different port than the existing forward.
      await rebuildMantadManagedTunnel(userDataPath, environment.id)
      const dir = mantadSlotDir(slot, stopped.version)
      if (stopped.state === 'daemon-kept') {
        // A retained daemon keeps old attribution, so preserve the warning.
        return { outcome: 'not-restarted', reason: stopped.reason }
      }
      const session = parseMantadLaunchSshSession(
        await execMantadRemote(
          slot,
          mantadLaunchSshSessionProbeCommand(slot.host, dir, slot.userDataDir)
        )
      )
      if (session === 'exited') {
        const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
        return {
          outcome: 'not-restarted',
          reason: translate(
            'settings.recoverServer.errors.restartedEndedSshSession',
            'This host’s Manta server restarted, but its terminals still belong to an SSH session that has ended: its terminal daemon was still running, or this connection opens a new SSH session for each command. Turn on SSH connection reuse for this host if it is off, then restart again.'
          )
        }
      }
      return { outcome: 'restarted', environmentId: environment.id }
    }
  )
}
