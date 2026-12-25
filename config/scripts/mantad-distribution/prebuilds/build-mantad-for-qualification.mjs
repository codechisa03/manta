import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { buildMantadNode } from './build-mantad-node.mjs'
import { currentTarget } from './server-build-target.mjs'
import { buildMantadNodeJavaScript } from '../server-bundle/mantad-node-javascript.mjs'

const sharedJavaScript = join(process.env.RUNNER_TEMP, 'mantad-qualification-javascript')
if (process.argv[2] === 'javascript') {
  // Refuse to mix bundles from different checkouts.
  mkdirSync(sharedJavaScript)
  await buildMantadNodeJavaScript(sharedJavaScript)
} else if (process.argv[2] === 'assemble') {
  await buildMantadNode({
    target: currentTarget(),
    outputDir: join(process.cwd(), 'out', 'mantad'),
    sharedJavaScript
  })
} else {
  throw new Error('Expected javascript or assemble')
}
