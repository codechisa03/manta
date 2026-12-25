/**
 * Lets a WSL distro stop once its mantad idle-stops with nothing left to keep. The desktop's
 * holder keeps the distro up; it reads this request and ends after mantad's pid exits.
 */
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { MANTAD_WSL_HOLDER_RELEASE_FILENAME } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-idle-exit'
import { writeSecureFile } from '../../../shared/secure-storage/secure-file'
import { MANTAD_WSL_HOST_ENV } from '../../../shared/remote-runtime/serve-supervisor/mantad-server-launch-env'
import type { MantadDaemonRetirement } from '../daemon/mantad-daemon-retirement'

export function mantadWslHolderReleasePath(userDataPath: string): string {
  return join(userDataPath, MANTAD_WSL_HOLDER_RELEASE_FILENAME)
}

/**
 * Only a WSL-host launch has a holder, and only a daemon that proved itself empty and left shows
 * no terminal would die with the distro. Why the launch marker: a setsid'd mantad may lack WSL_DISTRO_NAME.
 */
export function idleStopMayReleaseWslHolder(
  env: NodeJS.ProcessEnv,
  daemon: MantadDaemonRetirement
): boolean {
  return env[MANTAD_WSL_HOST_ENV] === '1' && daemon.retirement === 'retired'
}

export function requestMantadWslHolderRelease(userDataPath: string, pid = process.pid): void {
  writeSecureFile(mantadWslHolderReleasePath(userDataPath), `${pid}\n`)
}

/**
 * A starting mantad may be given work, so any earlier request no longer stands. WSL-host launches
 * only; never throws, so a locked or unwritable data root cannot fail a start or a stop.
 */
export function withdrawMantadWslHolderRelease(
  userDataPath: string,
  env: NodeJS.ProcessEnv = process.env
): void {
  if (env[MANTAD_WSL_HOST_ENV] !== '1') {
    return
  }
  try {
    rmSync(mantadWslHolderReleasePath(userDataPath), { force: true })
  } catch (error) {
    console.error('[mantad] could not withdraw the WSL holder release request:', error)
  }
}
