import { dirname, join } from 'node:path'
import {
  MANTAD_TEMPLATE_TARGETS_DIR,
  isMantadExecutableArtifact,
  mantadArtifactFilenames,
  mantadTemplateCommonFilenames,
  mantadTemplatePackagedRipgrep,
  mantadTemplateTargetFilenames
} from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import {
  mantadStandaloneArtifactFilenames,
  mantadStandaloneTemplateCommonFilenames,
  mantadStandaloneTemplateTargetFilenames
} from '../../../shared/remote-runtime/mantad-distribution/mantad-standalone-artifacts'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import type { ArtifactSource, ExpectedSha256 } from './mantad-artifact-source-verification'
import {
  isStandaloneBunTemplateManifest,
  resolveManifestTarget,
  type MantadTemplateManifest
} from './mantad-template-manifest'
import { MantadHostUnsupportedError } from '../diagnostics/mantad-host-unavailable'

export function resolveTemplateArtifactSources(
  templateDir: string,
  target: NodeRuntimeTarget,
  manifest: MantadTemplateManifest,
  mobileWebAssets: readonly string[]
): ArtifactSource[] {
  const resolvedTarget = resolveManifestTarget(manifest, target)
  const targetDir = join(templateDir, MANTAD_TEMPLATE_TARGETS_DIR, resolvedTarget)
  const targetManifest = manifest.targets[resolvedTarget]
  if (!targetManifest) {
    if (isStandaloneBunTemplateManifest(manifest) && target === 'linux-x64-glibc217') {
      throw new MantadHostUnsupportedError(
        'This host has Linux glibc below 2.28, which the standalone Manta server does not support (minimum glibc 2.28 required).'
      )
    }
    throw new MantadHostUnsupportedError(`Packaged mantad template does not support ${target}`)
  }
  const packagedRipgrep = mantadTemplatePackagedRipgrep(
    manifest.schemaVersion,
    resolvedTarget,
    targetManifest.packagedRipgrep
  )
  const standalone = isStandaloneBunTemplateManifest(manifest)
  const shared = manifest.packagedCommonPaths
  const targetFiles = new Set(
    standalone
      ? mantadStandaloneTemplateTargetFilenames(resolvedTarget)
      : mantadTemplateTargetFilenames(resolvedTarget)
  )
  const allFilenames = standalone
    ? mantadStandaloneArtifactFilenames(resolvedTarget, mobileWebAssets)
    : mantadArtifactFilenames(resolvedTarget, mobileWebAssets)
  const required = allFilenames.map((filename) => {
    const rel = shared && Object.hasOwn(shared, filename) ? shared[filename] : undefined
    const root =
      rel || filename === packagedRipgrep
        ? dirname(templateDir)
        : targetFiles.has(filename)
          ? targetDir
          : templateDir
    return {
      filename,
      path: join(root, ...(rel ?? filename).split('/')),
      executable: isMantadExecutableArtifact(filename)
    }
  })
  if (!targetManifest.browserName) {
    return required
  }
  return [
    ...required,
    {
      filename: targetManifest.browserName,
      path: join(
        targetManifest.packagedBrowser ? dirname(templateDir) : targetDir,
        targetManifest.browserName
      ),
      executable: true
    }
  ]
}

export function resolveExpectedTemplateSha256(
  target: NodeRuntimeTarget,
  manifest: MantadTemplateManifest,
  mobileWebAssets: readonly string[]
): Map<string, ExpectedSha256> {
  const resolvedTarget = resolveManifestTarget(manifest, target)
  const targetManifest = manifest.targets[resolvedTarget]
  if (!targetManifest) {
    if (isStandaloneBunTemplateManifest(manifest) && target === 'linux-x64-glibc217') {
      throw new MantadHostUnsupportedError(
        'This host has Linux glibc below 2.28, which the standalone Manta server does not support (minimum glibc 2.28 required).'
      )
    }
    throw new MantadHostUnsupportedError(`Packaged mantad template does not support ${target}`)
  }
  const standalone = isStandaloneBunTemplateManifest(manifest)
  const expected = new Map<string, ExpectedSha256>()
  const commonFiles = standalone
    ? mantadStandaloneTemplateCommonFilenames(mobileWebAssets)
    : mantadTemplateCommonFilenames(mobileWebAssets)
  for (const filename of commonFiles) {
    const sha256 = manifest.commonSha256[filename]
    if (!sha256) {
      throw new Error(`Packaged mantad template manifest omits ${filename}`)
    }
    expected.set(filename, { sha256, label: `mantad template ${filename}` })
  }
  const targetFiles = standalone
    ? mantadStandaloneTemplateTargetFilenames(resolvedTarget)
    : mantadTemplateTargetFilenames(resolvedTarget)
  for (const filename of targetFiles) {
    const sha256 = targetManifest.files[filename]
    if (!sha256) {
      throw new Error(`Packaged mantad template manifest omits ${target} ${filename}`)
    }
    expected.set(filename, { sha256, label: `${target} ${filename}` })
  }
  if (targetManifest.browserName && targetManifest.browserSha256) {
    if (expected.has(targetManifest.browserName)) {
      throw new Error(`Packaged mantad template ${target} browser name collides with a slot file`)
    }
    expected.set(targetManifest.browserName, {
      sha256: targetManifest.browserSha256,
      label: `${target} browser`
    })
  }
  return expected
}
