import { MANTAD_LAUNCHER_FILENAME } from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import { MANTAD_BUILD_HASH_FILENAME } from '../../../shared/remote-runtime/mantad-distribution/mantad-build-identity'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { execMantadRemote, type MantadRemoteExecTarget } from './mantad-remote-runtime-control'
import { mantadWindowsSlotOpCommand } from './mantad-remote-windows-node'
import { remoteSha256Command } from './remote-sha256-command'
import { MANTAD_BUILD_HASH_MARKER as BUILD_HASH_MARKER } from '../host-state/mantad-windows-host-script'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'

export async function readRemoteMantadBuildHash(
  target: MantadRemoteExecTarget,
  remoteInstallDir: string
): Promise<string> {
  const output = await execMantadRemote(
    target,
    remoteMantadBuildHashCommand(target.host, remoteInstallDir)
  )
  const match = output.match(new RegExp(`${BUILD_HASH_MARKER}\\s+([a-fA-F0-9]{16})`, 'u'))
  if (!match?.[1]) {
    throw new Error('Could not verify the installed mantad build hash.')
  }
  return match[1].toLowerCase()
}

export function remoteMantadBuildHashCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string
): string {
  if (isWindowsRemoteHost(host)) {
    return mantadWindowsSlotOpCommand(host, remoteInstallDir, 'build-hash', [
      joinRemotePath(host, remoteInstallDir, MANTAD_LAUNCHER_FILENAME)
    ])
  }
  const buildHashPath = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, MANTAD_BUILD_HASH_FILENAME)
  )
  const standalonePath = quotePosixShell(joinRemotePath(host, remoteInstallDir, 'mantad'))
  const path = quotePosixShell(joinRemotePath(host, remoteInstallDir, MANTAD_LAUNCHER_FILENAME))
  // Prefer precomputed `.build-hash` for standalone Bun slots (avoids hashing a ~95 MB binary over SSH);
  // fall back to sha256sum/shasum on the launcher or standalone executable.
  return [
    `if [ -f ${standalonePath} ] && [ -r ${buildHashPath} ]; then`,
    `manta_hash=$(tr -d '\\r\\n' < ${buildHashPath});`,
    `case "$manta_hash" in [0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]) printf '%s %s\\n' ${quotePosixShell(BUILD_HASH_MARKER)} "$manta_hash"; exit 0;; esac; fi;`,
    `if [ -f ${standalonePath} ] && [ -r ${standalonePath} ]; then manta_target=${standalonePath};`,
    `elif [ -f ${path} ] && [ -r ${path} ]; then manta_target=${path}; else exit 1; fi;`,
    `manta_hash=$(${remoteSha256Command('"$manta_target"')});`,
    `case "$manta_hash" in [0-9a-fA-F][0-9a-fA-F]*) printf '%s %.16s\\n' ${quotePosixShell(BUILD_HASH_MARKER)} "$manta_hash";; esac`
  ].join(' ')
}
