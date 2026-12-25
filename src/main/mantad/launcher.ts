import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { MANTAD_SERVER_ENTRY_FILENAME } from '../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import {
  assertMantadServerRuntime,
  handoffToBundledMantad
} from './runtime-launch/mantad-bundled-runtime'
import { MANTAD_EXIT_CONFIGURATION } from './serve-startup/mantad-configuration-exit'
import { enableManagedMantadCompileCache } from './runtime-launch/mantad-compile-cache'

declare const MANTAD_SERVER_SHA256: string

let loadServer: (() => void) | undefined

try {
  if (!handoffToBundledMantad()) {
    assertMantadServerRuntime()
    const entry = realpathSync(process.argv[1] ?? __filename)
    const server = join(dirname(entry), MANTAD_SERVER_ENTRY_FILENAME)
    if (createHash('sha256').update(readFileSync(server)).digest('hex') !== MANTAD_SERVER_SHA256) {
      throw new Error('The Manta server does not match its launcher')
    }
    loadServer = () => {
      enableManagedMantadCompileCache(dirname(entry))
      createRequire(entry)(server)
    }
  }
} catch (error) {
  console.error('mantad: failed to launch:', error)
  process.exit(MANTAD_EXIT_CONFIGURATION)
}

loadServer?.()
