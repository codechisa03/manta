import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { resolveMantadDeploymentTargetFacts } from '../install/mantad-deployment-target'
import { MantadHostUnsupportedError } from '../../mantad/diagnostics/mantad-host-unavailable'
import type { MantadHostTransport } from '../install/mantad-host-transport'
import { pinnedRuntimeTargetForHost } from '../install/pinned-runtime-host-target'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/** Lets a caller that knows the host kind add its own fix; the message is the one SSH shows. */
export class MantadHostGlibcUnsupportedError extends MantadHostUnsupportedError {
  constructor(target: string, glibc: string) {
    super(`No Manta runtime supports ${target} with glibc ${glibc}.`)
  }
}

export async function resolveMantadRuntimeTarget(options: {
  conn: MantadHostTransport
  host: RemoteHostPlatform
  signal?: AbortSignal
  exec?: (command: string) => Promise<string>
}): Promise<NodeRuntimeTarget> {
  const facts = await resolveMantadDeploymentTargetFacts(options)
  const target = pinnedRuntimeTargetForHost(facts)
  if (!target) {
    const glibc = facts.glibc ? `${facts.glibc.major}.${facts.glibc.minor}` : 'unknown'
    throw new MantadHostGlibcUnsupportedError(facts.target, glibc)
  }
  return target
}
