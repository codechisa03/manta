import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { MANTAD_TEMPLATE_MANIFEST_FILENAME } from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import { MantadTemplateManifestSchema, resolveManifestTarget } from './mantad-template-manifest'

/** A Bun build of this app's servers, offered beside the bundled Node one; no released app carries it yet. */
export async function readMantadBunTemplate(
  target: NodeRuntimeTarget
): Promise<{ templateDir: string; bunVersion: string } | null> {
  const templateDir = process.env.MANTA_MANTAD_BUN_TEMPLATE_PATH
  if (!templateDir) {
    return null
  }
  const manifest = MantadTemplateManifestSchema.parse(
    JSON.parse(await readFile(join(templateDir, MANTAD_TEMPLATE_MANIFEST_FILENAME), 'utf8'))
  )
  const { bunVersion } = manifest
  return bunVersion && Object.hasOwn(manifest.targets, resolveManifestTarget(manifest, target))
    ? { templateDir, bunVersion }
    : null
}
