import process from 'node:process'
import {
  MANTA_INTERNAL_CHILD_FLAG,
  resolveMantaInternalChildName
} from '../../../src/shared/runtime/mantad-internal-child'
import { enableZodJitlessForBunAot } from '../../../src/shared/schema/lazy-zod-schema'
import { excludeReservedMemoryFromCoreDumps } from './manta-runtime-core-dump'

declare const __MANTA_DAEMON_VERSION__: string

excludeReservedMemoryFromCoreDumps()
enableZodJitlessForBunAot()

async function bootDaemon(): Promise<void> {
  if (process.argv[2] === '--identity') {
    // The app checks this before it installs a download.
    process.stdout.write(`${__MANTA_DAEMON_VERSION__} ${process.platform}-${process.arch}\n`)
    return
  }
  const childName = process.argv[3] ?? ''
  if (
    process.argv[2] !== MANTA_INTERNAL_CHILD_FLAG ||
    childName !== resolveMantaInternalChildName('daemon-entry')
  ) {
    process.stderr.write('manta-daemon-runtime only runs the terminal daemon\n')
    process.exit(1)
  }
  // Bun read this before JS started; terminals must not inherit it.
  delete process.env.BUN_OPTIONS
  process.argv = [process.argv[0] ?? process.execPath, process.execPath, ...process.argv.slice(4)]
  await import('../../../src/main/daemon/daemon-entry')
}

void bootDaemon().catch((error: unknown) => {
  console.error('[manta-daemon-runtime] Fatal startup error:', error)
  process.exit(1)
})
