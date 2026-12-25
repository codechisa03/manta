import type { MantadPreflightRuntimeIdentity } from '../../../shared/remote-runtime/mantad-distribution/mantad-profile-preflight'
import {
  MANTAD_STANDALONE_TARBALL_CORE_ARTIFACTS,
  MANTAD_TARBALL_CORE_ARTIFACTS,
  type MantadServerTarballManifest
} from '../../../shared/remote-runtime/serve-supervisor/mantad-supervised-update-handoff'
import { isBunCompiledExecutable } from '../../../shared/runtime/bun-compiled-executable'
import type { ExtractedMantadRelease } from './mantad-release-archive'

/** An update never changes a host's runtime, so the running one decides which releases fit. */
export function installedMantadRuntime(): MantadServerTarballManifest['runtime'] {
  return isBunCompiledExecutable() ? 'standalone-bun' : 'node'
}

export function mantadCoreArtifacts(
  runtime: MantadServerTarballManifest['runtime']
): readonly string[] {
  return runtime === 'node' ? MANTAD_TARBALL_CORE_ARTIFACTS : MANTAD_STANDALONE_TARBALL_CORE_ARTIFACTS
}

export function mantadReleaseRuntimeIdentity(
  release: Pick<ExtractedMantadRelease, 'runtime' | 'nodeVersion'>
): MantadPreflightRuntimeIdentity {
  return release.runtime === 'node' && release.nodeVersion
    ? { runtime: 'node', runtimeVersion: release.nodeVersion }
    : { runtime: 'bun', runtimeVersion: '*' }
}
