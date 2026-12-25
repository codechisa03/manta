// Stage pinned Node and a content-addressed host script so Windows operations share verified bytes without replacing running clients' code.
import { join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { ensureRemoteMantadNodeRuntime } from '../install/mantad-remote-node-runtime'
import {
  installMantadWindowsHostScript,
  mantadRemoteBaseDir,
  tagWindowsPreparationError
} from '../install/mantad-remote-windows-node'
import { materializeNodeRuntimeArchive } from '../../node-runtime/pinned-runtime-materializer'
import type { MantadHostTransport } from '../install/mantad-host-transport'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

export async function prepareWindowsMantadHost(options: {
  conn: MantadHostTransport
  host: RemoteHostPlatform
  remoteHome: string
  serverTarget: NodeRuntimeTarget
  signal?: AbortSignal
}): Promise<void> {
  const baseDir = mantadRemoteBaseDir(options.host, options.remoteHome)
  await ensureRemoteMantadNodeRuntime({
    conn: options.conn,
    host: options.host,
    // The runtime store is a sibling of slots; only this synthetic slot's parent is used.
    slotDir: joinRemotePath(options.host, baseDir, 'mantad-host'),
    target: options.serverTarget,
    archivePath: () =>
      materializeNodeRuntimeArchive(
        options.serverTarget,
        join(getAppEnvironment().getPath('userData'), 'mantad-artifacts'),
        { signal: options.signal }
      ),
    signal: options.signal
  }).catch((error: unknown) => {
    throw tagWindowsPreparationError(error, 'windows_node_prepare')
  })
  await installMantadWindowsHostScript(options, baseDir)
}
