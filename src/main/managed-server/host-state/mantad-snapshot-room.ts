/** Check snapshot room before stopping a serving incumbent (#30491). */
import { mantadRemoteBaseDir } from '../install/mantad-remote-windows-node'
import { execMantadRemoteOr } from '../install/mantad-remote-runtime-control'
import {
  MANTAD_STATE_SNAPSHOT_DIR,
  type MantadActivationRecord
} from '../activation/mantad-activation-record'
import {
  mantadSnapshotShortfallKb,
  mantadSnapshotShortfallMessage,
  mantadSnapshotSpaceCommand,
  parseMantadSnapshotSpace
} from './mantad-state-snapshot-space'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import type { MantadSlotOptions } from '../activation/mantad-recovery-slot'

export const MANTAD_SNAPSHOT_SPACE_INSUFFICIENT_CODE = 'mantad_snapshot_space_insufficient'

export function mantadSnapshotsRoot(options: Pick<MantadSlotOptions, 'host' | 'remoteHome'>): string {
  return joinRemotePath(
    options.host,
    mantadRemoteBaseDir(options.host, options.remoteHome),
    MANTAD_STATE_SNAPSHOT_DIR
  )
}

/** Unknown room proceeds to authoritative capture; return a refusal only for proven insufficient space. */
export async function mantadSnapshotRoomRefusal(
  options: MantadSlotOptions,
  record: MantadActivationRecord,
  fullVersion: string
): Promise<string | null> {
  const baseDir = mantadRemoteBaseDir(options.host, options.remoteHome)
  const command = mantadSnapshotSpaceCommand(
    options.host,
    options.userDataDir,
    mantadSnapshotsRoot(options),
    baseDir,
    record.snapshot ? [record.snapshot.dirName] : []
  )
  if (!command) {
    return null
  }
  const space = parseMantadSnapshotSpace(await measureRoom(options, command))
  const shortfall = mantadSnapshotShortfallKb(space)
  return space && shortfall !== null
    ? mantadSnapshotShortfallMessage(space, shortfall, {
        userDataDir: options.userDataDir,
        baseDir,
        fullVersion,
        active: record.active
      })
    : null
}

async function measureRoom(options: MantadSlotOptions, command: string): Promise<string> {
  try {
    return await execMantadRemoteOr(options, command)
  } catch (error) {
    // Unconfirmed read-only cleanup leaves room unknown; capture decides, unless caller cancelled.
    if (isUnconfirmedSshCommandTermination(error) && !options.signal?.aborted) {
      return ''
    }
    throw error
  }
}
