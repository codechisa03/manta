import type { PreparedLaunchSshAuthSock } from './mantad-ssh-auth-sock'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { WslMantadHostTarget } from '../../wsl/mantad/wsl-mantad-host-target'
import type { RemoteInstallTransport } from './remote-install-transport'
import type { MantadLaunchDetach } from './mantad-remote-launch'

/** Host target for in-place local Linux mantad management without SSH or WSL. */
export type LocalMantadHostTarget = {
  readonly kind: 'local'
  readonly id: string
  readonly label: string
}

/** Only id/label have the same meaning across host kinds. */
export type MantadHostTarget = SshTarget | WslMantadHostTarget | LocalMantadHostTarget

export function isWslMantadHostTarget(target: MantadHostTarget): target is WslMantadHostTarget {
  return 'kind' in target && target.kind === 'wsl'
}

export function isLocalMantadHostTarget(target: MantadHostTarget): target is LocalMantadHostTarget {
  return 'kind' in target && target.kind === 'local'
}

export function isSshMantadHostTarget(target: MantadHostTarget): target is SshTarget {
  return !isWslMantadHostTarget(target) && !isLocalMantadHostTarget(target)
}

export type MantadLaunchOptions = {
  preparedSshAuthSock?: PreparedLaunchSshAuthSock | null
  /** The user's own act: WSL launches only. */
  setAsideLeftovers?: boolean
}

export type MantadHostTransport = RemoteInstallTransport & {
  readonly cleanupTransport?: MantadHostTransport
  /** Verify bytes in a new private payload. The caller owns publication and cleanup. */
  readonly uploadPrivatePayload?: (
    source: string,
    destination: string,
    signal?: AbortSignal
  ) => Promise<void>
  getTarget(): MantadHostTarget
  /** Absent on SSH, which detaches with nohup. */
  readonly mantadLaunchDetach?: MantadLaunchDetach
  /** The user asked to set the last server's leftover files aside, once it is proven gone. */
  readonly mantadSetAsideLeftovers?: boolean
  /** Pass client-only host facts at launch; SSH adds none. */
  readonly mantadLaunchEnv?: (
    launch: MantadLaunchEnvRequest
  ) => Promise<readonly MantadLaunchEnvEntry[]>
  /** The same host with `signal` also cancelling every command; its cleanup transport stays uncancelled. */
  readonly withOperationSignal?: (signal: AbortSignal) => MantadHostTransport
  /** POSIX transport whose every host command first runs the fence statement. */
  readonly withCommandFence?: (fence: string) => MantadHostTransport
  /** True when exec channels forward an SSH agent over a persistent SSH session (ssh2 or ControlMaster). */
  readonly hasPersistentAgentForwarding?: () => boolean
  /** True once the underlying SSH session has been permanently disposed. */
  readonly isDisposed?: () => boolean
  /** Current SSH connection status when backed by an SshConnection. */
  readonly getState?: () => { status: string }
}

/** The slot being launched; entries only its own build understands must check the version. */
export type MantadLaunchEnvRequest = { readonly fullVersion: string }

/** `keep-existing` applies the value only when the launching shell has none, so a user's own setting wins. */
export type MantadLaunchEnvEntry = readonly [name: string, value: string, mode?: 'keep-existing']
