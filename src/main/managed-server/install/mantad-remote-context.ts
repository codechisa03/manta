import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { MantadActivationRecord } from '../activation/mantad-activation-record'
import { readMantadActivationRecord } from '../activation/mantad-activation-record-store'
import { resolveMantadRuntimeTarget } from '../lifecycle/mantad-runtime-target'
import { LINUX_LIBC_FIRST_PROBE } from '../../node-runtime/linux-libc-probe'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { prepareWindowsMantadHost } from '../host-state/mantad-windows-host-preparation'
import {
  isWslMantadHostTarget,
  type MantadHostTarget,
  type MantadHostTransport
} from './mantad-host-transport'
import {
  decideMantadMachineHome,
  mantadMachineDataRoot,
  mantadMachineHomeDir,
  mantadMachineHomeProbeCommand,
  mantadMachineOwnershipUnresolvedMessage,
  parseMantadMachineHomeProbe
} from '../host-state/mantad-machine-home'
import {
  mantadMachineClaimCommand,
  readMantadMachineClaimAnswer
} from '../host-state/mantad-machine-claim-command'
import { execMantadRemote, type MantadRemoteExecTarget } from './mantad-remote-runtime-control'
import { readRemoteHomeCommand } from '../../ssh/remote-exec/ssh-remote-commands'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  normalizeRemoteHome,
  validateRemoteHome,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import { detectRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform-detection'
import { MantadHostUnsupportedError } from '../../mantad/diagnostics/mantad-host-unavailable'
import {
  clearSshHostPlatformWindowsShellEvidence,
  rememberSshHostPlatform
} from '../../ssh/remote-host/ssh-host-platform-memo'

const earlyHosts = new WeakMap<object, RemoteHostPlatform>()
export function sshFailureChain(error: unknown) {
  const chain = new Set<object>()
  while (error && typeof error === 'object' && !chain.has(error)) {
    chain.add(error)
    if (chain.size === 5) {
      break
    }
    try {
      error = 'cause' in error ? error.cause : undefined
    } catch {
      break
    }
  }
  return [...chain]
}
export function readEarlySshHostPlatform(error: unknown, chain = sshFailureChain(error)) {
  return chain.map((node) => earlyHosts.get(node)).find(Boolean)
}

/** Default SSH generic retains compatibility with lifecycle consumers requiring SSH-only fields. */
export type MantadRemoteContext<Target extends MantadHostTarget = SshTarget> = {
  activationRecord: MantadActivationRecord
  /** Select a compatible runtime when host glibc is below the default pin's floor. */
  serverTarget: NodeRuntimeTarget
  connection: MantadHostTransport
  host: RemoteHostPlatform
  /** Login or machine-specific home for shared-home isolation; userDataDir must follow the same owner. */
  remoteHome: string
  target: Target
  userDataDir: string
}

export async function resolveMantadRemoteContext<Target extends MantadHostTarget = SshTarget>(
  target: Target,
  connection: MantadHostTransport,
  signal?: AbortSignal,
  detectedHost?: RemoteHostPlatform,
  /**
   * Facts the caller already read on this host. `loginHome` serves only login-home placement;
   * `firstLibcProbeOutput` answers the libc probe's first command, whose fallbacks still run.
   */
  known: {
    loginHome?: string
    firstLibcProbeOutput?: string
    /** Replaces the plain activation record read; WSL reads its connect snapshot here. */
    readActivationRecord?: (
      target: MantadRemoteExecTarget & { remoteHome: string; userDataDir: string }
    ) => Promise<MantadActivationRecord>
  } = {}
): Promise<MantadRemoteContext<Target>> {
  if (!detectedHost && !isWslMantadHostTarget(target)) {
    clearSshHostPlatformWindowsShellEvidence(target.id)
  }
  const host = detectedHost ?? (await detectRemoteHostPlatform(connection, { signal }))
  if (!host) {
    throw new MantadHostUnsupportedError(
      isWslMantadHostTarget(target)
        ? 'Manta’s server doesn’t support this WSL distro’s platform. Use an x64 or arm64 Linux distro.'
        : 'Manta’s server doesn’t support this SSH host’s platform.'
    )
  }
  const tagFailure = (error: unknown): never => {
    if (error && typeof error === 'object' && !isWslMantadHostTarget(target)) {
      earlyHosts.set(error, host)
    }
    throw error
  }
  const remote = { conn: connection, host, signal }
  const { mantadHome: remoteHome, userDataDir } = await resolveMantadMachineHome(
    remote,
    !isWslMantadHostTarget(target),
    known.loginHome
  ).catch(tagFailure)
  let firstLibcProbeOutput = known.firstLibcProbeOutput
  const serverTarget = await resolveMantadRuntimeTarget({
    conn: connection,
    host,
    signal,
    ...(firstLibcProbeOutput === undefined
      ? {}
      : {
          exec: async (command: string) => {
            if (command === LINUX_LIBC_FIRST_PROBE && firstLibcProbeOutput !== undefined) {
              const output = firstLibcProbeOutput
              firstLibcProbeOutput = undefined
              return output
            }
            // The fallbacks run exactly as the default exec would.
            return execCommand(connection, command, { signal })
          }
        })
  }).catch(tagFailure)
  if (!isWslMantadHostTarget(target)) {
    rememberSshHostPlatform(target.id, host, serverTarget)
  }
  if (isWindowsRemoteHost(host)) {
    // Prepare pinned Node before even reading activation state on Windows.
    await prepareWindowsMantadHost({
      conn: connection,
      host,
      remoteHome,
      serverTarget,
      signal
    })
  }
  const activationRecord = await (known.readActivationRecord ?? readMantadActivationRecord)({
    ...remote,
    remoteHome,
    userDataDir
  })
  return {
    activationRecord,
    serverTarget,
    connection,
    host,
    remoteHome,
    target,
    userDataDir
  }
}

/** Resolve per-machine state for shared POSIX homes; Windows and WSL retain login-home placement. */
export async function resolveMantadMachineHome(
  remote: MantadRemoteExecTarget,
  keyByMachine: boolean,
  knownLoginHome?: string
): Promise<{ loginHome: string; mantadHome: string; userDataDir: string }> {
  const { host } = remote
  if (!keyByMachine || isWindowsRemoteHost(host)) {
    const loginHome = normalizeRemoteHome(
      knownLoginHome ?? (await execMantadRemote(remote, readRemoteHomeCommand(host))),
      host
    )
    if (!validateRemoteHome(loginHome, host)) {
      throw new Error(`Remote home is not a valid path: ${loginHome.slice(0, 100)}`)
    }
    return {
      loginHome,
      mantadHome: loginHome,
      userDataDir: joinRemotePath(host, loginHome, '.manta')
    }
  }
  const probe = parseMantadMachineHomeProbe(
    await execMantadRemote(remote, mantadMachineHomeProbeCommand(host)),
    host
  )
  const { loginHome } = probe
  let decision = decideMantadMachineHome(probe, host)
  if (decision.kind === 'unresolved') {
    throw new Error(
      mantadMachineOwnershipUnresolvedMessage(
        decision.machineKey,
        probe.identity?.hostname ?? null,
        decision.cause
      )
    )
  }
  if (decision.kind === 'claim') {
    const won = readMantadMachineClaimAnswer(
      await execMantadRemote(remote, mantadMachineClaimCommand(host, loginHome, decision.machineKey))
    )
    if (won.state !== 'present') {
      throw new Error(won.message)
    }
    decision =
      won.machineKey === decision.machineKey
        ? { kind: 'login-home' }
        : { kind: 'machine-home', machineKey: decision.machineKey }
  }
  if (decision.kind === 'login-home') {
    return {
      loginHome,
      mantadHome: loginHome,
      userDataDir: joinRemotePath(host, loginHome, '.manta')
    }
  }
  const mantadHome = mantadMachineHomeDir(host, loginHome, decision.machineKey)
  await execMantadRemote(remote, `umask 077; mkdir -p ${quotePosixShell(mantadHome)}`)
  return {
    loginHome,
    mantadHome,
    userDataDir: mantadMachineDataRoot(host, loginHome, decision.machineKey)
  }
}
