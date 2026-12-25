/** Refuse WSL Add if a known paired server shares the distro mantad's public E2EE key; otherwise one install gets two desktop owners. Other desktops and data dirs outside ~/.manta are unobservable; deploy admission still guards them. */
import { errorMessage } from '../../../shared/errors/error-message'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { E2EE_KEYPAIR_FILENAME } from '../../../shared/remote-runtime/host-store/runtime-e2ee-keypair-file'
import type { WslHostAddResult } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  getPreferredPairingOffer,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { MantadHostTransport } from '../../managed-server/install/mantad-host-transport'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { wslHostAddRefusal } from './wsl-host-add-admission'

/** Keeps only the `publicKeyB64` value of an mantad key file on stdin; pipe into `head -n 1`. */
export const MANTAD_PUBLIC_KEY_SED = `sed -n 's/.*"publicKeyB64"[[:space:]]*:[[:space:]]*"\\([A-Za-z0-9+/=]*\\)".*/\\1/p'`

/** `home`'s mantad public key; the private key never leaves the distro. */
export function mantadPublicKeyCommand(home: string): string {
  // The redirect feeds sed, never head: head would print the file's raw first line.
  return `${MANTAD_PUBLIC_KEY_SED} < "${home}/.manta/${E2EE_KEYPAIR_FILENAME}" 2>/dev/null | head -n 1`
}

const READ_PUBLIC_KEY = mantadPublicKeyCommand('$HOME')

export async function readWslDistroMantadPublicKey(
  transport: MantadHostTransport,
  signal?: AbortSignal
): Promise<string | null> {
  const key = (await execCommand(transport, READ_PUBLIC_KEY, { signal })).trim()
  return /^[A-Za-z0-9+/]+={0,2}$/.test(key) ? key : null
}

/** A non-WSL server this desktop pairs with that is the distro's own mantad, if any. */
export function findServerSharingWslMantad(
  environments: readonly KnownRuntimeEnvironment[],
  distroPublicKeyB64: string | null
): KnownRuntimeEnvironment | null {
  if (!distroPublicKeyB64) {
    return null
  }
  return (
    environments.find(
      (environment) =>
        environment.mantadDeployment?.kind !== 'wsl' &&
        getPreferredPairingOffer(environment).publicKeyB64 === distroPublicKeyB64
    ) ?? null
  )
}

/** The shared-server refusal for adding `distro`, or null when no paired server shares its mantad. */
export async function wslHostSshManagedRefusal(
  distro: string,
  userDataPath: string,
  readPublicKey: (distro: string) => Promise<string | null>
): Promise<Extract<WslHostAddResult, { ok: false }> | null> {
  try {
    const sharing = findServerSharingWslMantad(
      // A conflict check before an add: a crash-zeroed list (#18766) must read as empty here.
      await listEnvironments(userDataPath, { recoverBlankStore: true }),
      await readPublicKey(distro)
    )
    return sharing
      ? wslHostAddRefusal('ssh-managed', 'sshManaged', { distro, server: sharing.name })
      : null
  } catch (error) {
    return {
      ok: false,
      kind: 'failed',
      message: errorMessage(error)
    }
  }
}
