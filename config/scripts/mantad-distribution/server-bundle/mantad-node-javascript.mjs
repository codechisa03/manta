import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'
import {
  buildMantadEntry,
  buildMantadCli,
  buildMantadLauncher,
  MANTAD_SERVER_BUILD_TARGET,
  MANTAD_BUNDLE_PLUGINS,
  MANTAD_EXTERNAL_MODULES,
  MANTAD_CHILD_ENTRY_POINTS,
  MANTAD_COMMONJS_MODULE_OPTIONS
} from './mantad-entry-build.mjs'
import {
  MANTAD_CLI_ENTRY_FILENAME,
  MANTAD_CLI_PACKAGE_FILENAME,
  MANTAD_LAUNCHER_FILENAME,
  MANTAD_SERVER_ENTRY_FILENAME
} from '../../../../src/shared/remote-runtime/mantad-distribution/mantad-artifacts.ts'
import { resolveBuildSourceCommit } from '../../build-identity/build-source-commit.mjs'

const ROOT = join(import.meta.dirname, '../../..', '..')

function buildForkedChildren(outdir) {
  return build({
    ...MANTAD_COMMONJS_MODULE_OPTIONS,
    // The runtime resolves each child by basename beside mantad.js.
    entryPoints: Object.values(MANTAD_CHILD_ENTRY_POINTS).map((entry) => join(ROOT, entry)),
    entryNames: '[name]',
    bundle: true,
    platform: 'node',
    target: MANTAD_SERVER_BUILD_TARGET,
    format: 'cjs',
    outdir,
    external: MANTAD_EXTERNAL_MODULES,
    plugins: MANTAD_BUNDLE_PLUGINS,
    metafile: true,
    minify: true,
    sourcemap: false,
    define: {
      ...MANTAD_COMMONJS_MODULE_OPTIONS.define,
      'process.env.NODE_ENV': '"production"'
    },
    logLevel: 'error'
  })
}

// Check metafile original specifiers, not resolved paths, to catch bundled Electron; inspect children too or daemon fork silently fails.
function collectImporters(metafiles, matches) {
  const importers = new Set()
  for (const metafile of metafiles) {
    for (const [file, info] of Object.entries(metafile.inputs)) {
      for (const imported of info.imports ?? []) {
        if (matches(imported.original ?? imported.path)) {
          importers.add(file)
        }
      }
    }
  }
  return importers
}

export async function buildMantadNodeJavaScript(outDir) {
  const children = await buildForkedChildren(outDir)
  const result = await buildMantadEntry(join(outDir, MANTAD_SERVER_ENTRY_FILENAME))
  const cliResult = await buildMantadCli(join(outDir, MANTAD_CLI_ENTRY_FILENAME))
  const { version: cliVersion } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  // Why commit: the stamp keys one serve-supervisor snapshot per build.
  const cliPackage = {
    type: 'commonjs',
    private: true,
    version: cliVersion,
    commit: resolveBuildSourceCommit()
  }
  writeFileSync(join(outDir, MANTAD_CLI_PACKAGE_FILENAME), `${JSON.stringify(cliPackage)}\n`)
  const launcherResult = await buildMantadLauncher(join(outDir, MANTAD_LAUNCHER_FILENAME))

  const output = Object.values(result.metafile.outputs).find(
    (o) => o.entryPoint === 'src/main/mantad/main.ts'
  )
  const metafiles = [
    launcherResult.metafile,
    result.metafile,
    cliResult.metafile,
    children.metafile
  ]
  const electronImporters = collectImporters(
    metafiles,
    (specifier) => specifier === 'electron' || specifier.startsWith('electron/')
  )
  const sqliteImporters = collectImporters(metafiles, (specifier) => specifier === 'node:sqlite')
  // A bundled UMD factory keeps its relative requires, which fail beside the single-file bundle (#33592).
  const umdInputs = metafiles.flatMap((metafile) =>
    Object.keys(metafile.inputs).filter((file) => /[\\/]lib[\\/]umd[\\/]/.test(file))
  )

  const graphErrors = []
  if (electronImporters.size > 0) {
    graphErrors.push(
      `${electronImporters.size} module(s) in the bundle import electron:\n${[...electronImporters]
        .map((file) => `  - ${file}`)
        .join('\n')}`
    )
  }
  if (sqliteImporters.size > 0) {
    graphErrors.push(
      `${sqliteImporters.size} module(s) in the bundle import node:sqlite:\n${[...sqliteImporters]
        .map((file) => `  - ${file}`)
        .join('\n')}`
    )
  }
  if (umdInputs.length > 0) {
    graphErrors.push(
      `${umdInputs.length} UMD module(s) in the bundle; resolve their ESM build in MANTAD_BUNDLE_PLUGINS:\n${umdInputs
        .map((file) => `  - ${file}`)
        .join('\n')}`
    )
  }

  if (graphErrors.length) {
    throw new Error(graphErrors.join('\n'))
  }
  console.log(
    `[build-mantad] JavaScript verified — ${(output.bytes / 1024 / 1024).toFixed(2)} MB, ${Object.keys(output.inputs).length} modules, zero electron and node:sqlite imports`
  )
}
