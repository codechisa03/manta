import process from 'node:process'
import {
  isMantaInternalChildName,
  MANTA_INTERNAL_CHILD_FLAG
} from '../../../../src/shared/runtime/mantad-internal-child'
import { enableZodJitlessForBunAot } from '../../../../src/shared/schema/lazy-zod-schema'
import { excludeReservedMemoryFromCoreDumps } from '../../desktop-build/manta-runtime-core-dump'
import { loadBundledSqlite, probeSqlite } from '../../desktop-build/manta-runtime-sqlite'

excludeReservedMemoryFromCoreDumps()

declare const __MANTA_BUN_AOT__: boolean | undefined
if (typeof __MANTA_BUN_AOT__ === 'boolean' && __MANTA_BUN_AOT__) {
  enableZodJitlessForBunAot()
}

async function bootMantadBunBinary(): Promise<void> {
  if (process.argv[2] === MANTA_INTERNAL_CHILD_FLAG) {
    const childName = process.argv[3] ?? ''
    const remainingArgs = process.argv.slice(4)
    if (childName === 'sqlite-probe') {
      loadBundledSqlite()
      process.stdout.write(`${probeSqlite()}\n`)
      return
    }
    if (!isMantaInternalChildName(childName)) {
      process.stderr.write(`Unknown internal Manta child target: ${childName}\n`)
      process.exit(1)
    }
    if (childName === 'cli') {
      try {
        loadBundledSqlite()
      } catch {
        // Most commands never open a database; Bun reports the failed library to any that does.
      }
      process.argv = [process.argv[0] ?? process.execPath, process.execPath, ...remainingArgs]
      const cliCwd =
        typeof process.env.MANTA_CLI_CWD === 'string' && process.env.MANTA_CLI_CWD.length > 0
          ? process.env.MANTA_CLI_CWD
          : process.cwd()
      if (remainingArgs[0] === 'mcp' && remainingArgs[1] === 'stdio-bridge') {
        const { main } = await import('../../../../src/cli/index')
        await main(remainingArgs, cliCwd)
      } else {
        await import('../../../../src/cli/runtime/app-launch/packaged-cli-interpreter')
        const { runCliExecutable } = await import('../../../../src/cli/cli-main')
        await runCliExecutable(remainingArgs, cliCwd)
      }
      return
    }
    // Bun reads BUN_OPTIONS before JS starts; clear our internal --smol marker on non-CLI internal children only.
    if (process.env.BUN_OPTIONS === '--smol') {
      delete process.env.BUN_OPTIONS
    }
    loadBundledSqlite()
    const { dispatchMantadInternalMainChild } = await import('./mantad-internal-child-dispatch')
    await dispatchMantadInternalMainChild(childName, remainingArgs)
    return
  }

  loadBundledSqlite()
  await import('../../../../src/main/mantad/main')
}

void bootMantadBunBinary().catch((error: unknown) => {
  console.error('[mantad-bun] Fatal startup error:', error)
  process.exit(1)
})
