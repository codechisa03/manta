import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  MANTAD_MOBILE_WEB_MANIFEST,
  MANTAD_VERSION,
  mantadArtifactFilenames
} from '../../../../src/shared/remote-runtime/mantad-distribution/mantad-artifacts.ts'
import { mantadStandaloneArtifactFilenames } from '../../../../src/shared/remote-runtime/mantad-distribution/mantad-standalone-artifacts.ts'
import { readMantadMobileWebAssetFilenames } from './mantad-mobile-web-bundle.mjs'

/** The runtime enters through `.runtime-node`'s executableSha256 string, never its bytes. */
export function computeMantadFullVersion(
  artifactDir,
  { target, agentBrowserFilename, standalone = false }
) {
  const hash = createHash('sha256')
  const filenames = standalone
    ? mantadStandaloneArtifactFilenames(
        target,
        existsSync(join(artifactDir, MANTAD_MOBILE_WEB_MANIFEST))
          ? readMantadMobileWebAssetFilenames(artifactDir)
          : null
      )
    : mantadArtifactFilenames(target, readMantadMobileWebAssetFilenames(artifactDir))
  for (const filename of filenames) {
    const artifactPath = join(artifactDir, filename)
    if (!existsSync(artifactPath)) {
      const manifestFile = standalone
        ? 'src/shared/remote-runtime/mantad-distribution/mantad-standalone-artifacts.ts'
        : 'src/shared/remote-runtime/mantad-distribution/mantad-artifacts.ts'
      throw new Error(
        `mantad declares ${filename} in ${standalone ? 'STANDALONE_COMMON_FILES' : 'MANTAD_ARTIFACTS'} ` +
          `but never emitted it. Add the build step, or drop it from ${manifestFile}.`
      )
    }
    hash.update(readFileSync(artifactPath))
  }
  if (agentBrowserFilename && existsSync(join(artifactDir, agentBrowserFilename))) {
    hash.update(readFileSync(join(artifactDir, agentBrowserFilename)))
  }
  return `${MANTAD_VERSION}+${hash.digest('hex').slice(0, 12)}`
}
