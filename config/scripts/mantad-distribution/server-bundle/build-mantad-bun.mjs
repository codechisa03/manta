#!/usr/bin/env node
// Compile a standalone Bun `mantad` binary backed by Rust `manta-terminal-host` and `manta-sidecar`
// so remote hosts need zero Node.js runtime or N-API (`node-pty` / `@parcel/watcher`) compatibility.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { build } from 'esbuild'
import {
  buildMantadCli,
  MANTAD_BUNDLE_PLUGINS,
  MANTAD_CHILD_ENTRY_POINTS,
  MANTAD_COMMONJS_MODULE_OPTIONS,
  MANTAD_EXTERNAL_MODULES,
  MANTAD_PRODUCTION_DEFINES,
  MANTAD_SERVER_BUILD_TARGET,
  mantadChildOutputFilename
} from './mantad-entry-build.mjs'
import {
  MANTAD_CLI_ENTRY_FILENAME,
  MANTAD_CLI_PACKAGE_FILENAME,
  MANTAD_COMPUTER_USE_RUNTIME_ARTIFACTS,
  MANTAD_EMOJI_SHORTCODE_DATASET,
  MANTAD_SERVER_TARGET_FILENAME,
  MANTAD_VERSION_FILENAME,
  MANTAD_WINDOWS_CLI_LAUNCHER_FILENAME,
  mantadRipgrepArtifact,
  mantadTargetShipsWorktreeCowClone
} from '../../../../src/shared/remote-runtime/mantad-distribution/mantad-artifacts.ts'
import {
  agentBrowserDependencyBinaryPath,
  mantadAgentBrowserNativeName
} from '../../../../src/shared/remote-runtime/mantad-distribution/mantad-agent-browser-name.ts'
import { buildWorktreeCowClone } from '../../native-build/build-worktree-cow-clone.mjs'
import { computeMantadFullVersion } from './mantad-artifact-version.mjs'
import { detectBunAotSupport, detectHostLinuxLibc } from './mantad-bun-host-support.mjs'
import { findMantadNativeHelper } from './mantad-native-helper-lookup.mjs'
import { assertSafeMantadBunOutDir } from './mantad-bun-out-dir-guard.mjs'
import { stageMantadMacosSqlite, verifyMantadSqlite } from './mantad-bundled-sqlite.mjs'
import { stageMantadMobileWebBundle } from './mantad-mobile-web-bundle.mjs'
import { stageMantadWindowsCliLauncher } from './mantad-windows-cli-launcher.mjs'
import { stageMantadWindowsProcessTree } from './mantad-windows-process-tree.mjs'
import { stageMantadWindowsSecurity } from './mantad-windows-security.mjs'
import { stageMantadWindowsRegistry } from './mantad-windows-registry.mjs'
import { resolveBuildSourceCommit } from '../../build-identity/build-source-commit.mjs'
import { verifyNativeBinaryFormat } from '../../native-build/native-binary-format.mjs'
import { windowsConptyRuntimeDir } from '../prebuilds/mantad-prebuild-slot-contents.mjs'
import { recordMantadAotOrderProfile, resolveMantadAotOrderConfig } from './mantad-aot-order.mjs'
import { BUN_AOT_TYPED_SOURCE_ARGS } from '../../desktop-build/bun-aot-typed-source.mjs'

const ROOT = join(import.meta.dirname, '../../..', '..')
const argv = process.argv.slice(2)

function argValue(flag) {
  const index = argv.indexOf(flag)
  return index !== -1 && index + 1 < argv.length ? argv[index + 1] : null
}

const SERVER_TARGET_TO_BUN_TARGET = {
  'darwin-arm64': 'bun-darwin-arm64',
  'darwin-x64': 'bun-darwin-x64-baseline',
  'linux-arm64-glibc': 'bun-linux-arm64',
  'linux-x64-glibc': 'bun-linux-x64-baseline',
  'linux-arm64-musl': 'bun-linux-arm64-musl',
  'linux-x64-musl': 'bun-linux-x64-musl-baseline',
  'win32-arm64': 'bun-windows-arm64',
  'win32-x64': 'bun-windows-x64-baseline'
}

const rawTarget = argValue('--target') ?? process.env.MANTAD_BUN_TARGET ?? null
const bunTarget = rawTarget ? (SERVER_TARGET_TO_BUN_TARGET[rawTarget] ?? rawTarget) : null
const bunExecutable = process.env.MANTAD_BUN_EXECUTABLE || 'bun'
const explicitDisableAot = argv.includes('--no-aot') || process.env.MANTAD_BUN_AOT === '0'
const explicitEnableAot =
  !explicitDisableAot && (argv.includes('--aot') || process.env.MANTAD_BUN_AOT === '1')
const enableTrim = argv.includes('--trim') || process.env.MANTAD_BUN_TRIM === '1'
const keepFunctionSource = argv.includes('--keep-function-source')
const outDir = resolve(
  argValue('--out-dir') ??
    argValue('--out') ??
    process.env.MANTAD_BUN_OUT_DIR ??
    join(ROOT, 'out', 'mantad-bun')
)
const shouldSmoke = argv.includes('--smoke')
const isWindowsTarget = bunTarget ? bunTarget.includes('windows') : process.platform === 'win32'
const targetPlatform = bunTarget
  ? bunTarget.includes('windows')
    ? 'win32'
    : bunTarget.includes('darwin')
      ? 'darwin'
      : 'linux'
  : process.platform
const targetArch = bunTarget ? (bunTarget.includes('arm64') ? 'arm64' : 'x64') : process.arch

const hostLibc = detectHostLinuxLibc()
const targetLibc =
  targetPlatform === 'linux'
    ? bunTarget
      ? bunTarget.includes('musl')
        ? 'musl'
        : 'glibc'
      : (hostLibc ?? 'glibc')
    : null
const buildTargetKey = `${targetPlatform}-${targetArch}`
const serverTarget = targetPlatform === 'linux' ? `${buildTargetKey}-${targetLibc}` : buildTargetKey
// Always pass explicit `--target` (including `-baseline` for x64) so host x64 builds never require AVX2.
const effectiveBunTarget = bunTarget ?? SERVER_TARGET_TO_BUN_TARGET[serverTarget] ?? null
const isHostTarget =
  targetPlatform === process.platform &&
  targetArch === process.arch &&
  (targetPlatform !== 'linux' || targetLibc === hostLibc)

const bunSupportsAot =
  !explicitDisableAot && isHostTarget ? detectBunAotSupport(bunExecutable) : false
if (explicitEnableAot && !isHostTarget) {
  throw new Error(
    `[build-mantad-bun] --aot cannot cross-compile to ${serverTarget}; run on a native ${serverTarget} host or pass --no-aot.`
  )
}
if (explicitEnableAot && !bunSupportsAot) {
  throw new Error(
    `[build-mantad-bun] --aot was requested, but ${bunExecutable} does not support \`bun build --aot\`.`
  )
}
// Default AOT ON for native host builds when the active Bun binary supports `--aot`.
const enableAot = !explicitDisableAot && isHostTarget && bunSupportsAot
const allowAotCodeFromDisk =
  !argv.includes('--no-aot-allow-code-from-disk') &&
  (enableAot ||
    argv.includes('--aot-allow-code-from-disk') ||
    process.env.MANTAD_BUN_AOT_ALLOW_CODE_FROM_DISK === '1')
const formatOptions = targetLibc ? { libc: targetLibc } : {}
const exeSuffix = isWindowsTarget ? '.exe' : ''
const mantadBinPath = join(outDir, `mantad${exeSuffix}`)

const resolveRustBinary = (crateName, binName) =>
  findMantadNativeHelper(crateName, `${binName}${exeSuffix}`, {
    root: ROOT,
    serverTarget,
    buildTargetKey,
    targetArch,
    isHostTarget
  })

const allowUnsafeOutDir =
  argv.includes('--allow-unsafe-out-dir') || process.env.MANTAD_BUN_ALLOW_UNSAFE_OUT_DIR === '1'
// Generous: a first run of a fresh ~100MB binary can sit behind an AV/Gatekeeper scan on CI.
const SMOKE_PROBE_TIMEOUT_MS = 60_000
const SMOKE_SHUTDOWN_TIMEOUT_MS = 15_000
const aotOrderConfig = resolveMantadAotOrderConfig({ argv, root: ROOT, bunExecutable, enableAot })
const MANTAD_BUN_ENTRY_POINT = 'config/scripts/mantad-distribution/server-bundle/mantad-bun-entry.ts'
const bunExternalModules = [...MANTAD_EXTERNAL_MODULES, 'cpu-features']
const rootPackageVersion = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
const baseBunArgs = [
  'build',
  join(ROOT, MANTAD_BUN_ENTRY_POINT),
  '--compile',
  '--minify',
  '--no-compile-autoload-dotenv',
  '--no-compile-autoload-bunfig',
  '--define',
  `__MANTA_CLI_VERSION__=${JSON.stringify(rootPackageVersion)}`,
  '--define',
  `__MANTA_BUN_AOT__=${enableAot ? 'true' : 'false'}`,
  // Bun aliases import.meta.env to process.env, so an undefined MODE would follow the host's environment.
  ...Object.entries(MANTAD_PRODUCTION_DEFINES).flatMap(([name, value]) => [
    '--define',
    `${name}=${value}`
  ]),
  ...(enableAot
    ? [
        '--aot',
        ...BUN_AOT_TYPED_SOURCE_ARGS,
        ...(allowAotCodeFromDisk ? ['--aot-allow-code-from-disk'] : []),
        ...(enableTrim ? ['--trim'] : []),
        ...(!keepFunctionSource ? ['--no-compile-function-source'] : [])
      ]
    : []),
  // Native --aot compiles directly for the host without fetching remote cross-compile targets.
  ...(!enableAot && effectiveBunTarget ? [`--target=${effectiveBunTarget}`] : []),
  ...bunExternalModules.flatMap((mod) => ['--external', mod])
]
if (aotOrderConfig.recordOrder) {
  recordMantadAotOrderProfile({
    bunExecutable,
    root: ROOT,
    baseBunArgs,
    orderFilePath: aotOrderConfig.orderFilePath,
    rootPackageVersion
  })
  process.exit(0)
}
assertSafeMantadBunOutDir(outDir, {
  root: ROOT,
  tmpDir: tmpdir(),
  runnerTemp: process.env.RUNNER_TEMP ?? '',
  allowUnsafe: allowUnsafeOutDir
})
rmSync(outDir, { recursive: true, force: true })
mkdirSync(join(outDir, 'bin'), { recursive: true })
const bunArgs = [
  ...baseBunArgs,
  ...(aotOrderConfig.useAotOrder ? [`--aot-order=${aotOrderConfig.bunOrderArgPath}`] : []),
  '--outfile',
  mantadBinPath
]
const compileResult = spawnSync(bunExecutable, bunArgs, { cwd: ROOT, stdio: 'inherit' })
if (compileResult.status !== 0) {
  throw new Error(`bun build --compile failed with exit code ${compileResult.status ?? 'unknown'}`)
}
if (!isWindowsTarget) {
  chmodSync(mantadBinPath, 0o755)
}
verifyNativeBinaryFormat(mantadBinPath, targetPlatform, targetArch, formatOptions)
const buildHash = createHash('sha256').update(readFileSync(mantadBinPath)).digest('hex').slice(0, 16)
writeFileSync(join(outDir, '.build-hash'), `${buildHash}\n`)
writeFileSync(join(outDir, '.aot'), enableAot ? '1\n' : '0\n')

// 2. Stage sibling Rust & native helper binaries into `bin/`.
for (const [crateName, binName, required] of [
  ['manta-terminal-host', 'manta-terminal-host', true],
  ['manta-sidecar', 'manta-sidecar', true],
  ['journal-file-lock', 'journal-file-lock', true],
  ['provider-exec', 'manta-provider-exec', !isWindowsTarget],
  ...(mantadTargetShipsWorktreeCowClone(serverTarget)
    ? [['worktree-cow-clone', 'manta-worktree-cow-clone', true]]
    : []),
  ...(targetPlatform === 'darwin' ? [['process-query-macos', 'manta-process-query', true]] : [])
]) {
  let source = resolveRustBinary(crateName, binName)
  if (!source && crateName === 'journal-file-lock' && isHostTarget) {
    const buildLock = spawnSync(
      process.execPath,
      [join(ROOT, 'config/scripts/native-build/build-journal-file-lock.mjs')],
      { cwd: ROOT, stdio: 'inherit' }
    )
    if (buildLock.status === 0) {
      source = resolveRustBinary(crateName, binName)
    }
  }
  if (!source && crateName === 'worktree-cow-clone' && isHostTarget) {
    source = buildWorktreeCowClone(
      join(ROOT, 'native', crateName, '.build', serverTarget, binName),
      targetArch,
      { glibcFloor: 'server' }
    )
  }
  if (!source && crateName === 'process-query-macos' && process.platform === 'darwin') {
    const buildQuery = spawnSync(
      process.execPath,
      [
        join(ROOT, 'config/scripts/native-build/macos/build-process-query-macos.mjs'),
        '--target',
        `darwin-${targetArch}`
      ],
      { cwd: ROOT, stdio: 'inherit' }
    )
    if (buildQuery.status === 0) {
      source = resolveRustBinary(crateName, binName)
    }
  }
  if (!source) {
    if (required) {
      throw new Error(
        `[build-mantad-bun] Required native binary ${binName}${exeSuffix} not found for ${serverTarget}; build native/${crateName} or set MANTAD_RUST_BIN_DIR.`
      )
    }
    continue
  }
  const dest = join(outDir, 'bin', `${binName}${exeSuffix}`)
  copyFileSync(source, dest)
  if (!isWindowsTarget) {
    chmodSync(dest, 0o755)
  }
  verifyNativeBinaryFormat(dest, targetPlatform, targetArch, formatOptions)
}

if (targetPlatform === 'darwin') {
  await stageMantadMacosSqlite({
    mantadBinPath,
    serverTarget,
    targetArch,
    binDir: process.env.MANTAD_RUST_BIN_DIR ?? join(ROOT, 'out', 'mantad-rust-bins')
  })
}

// 3. Build child worker scripts flat beside `mantad` and the bundled `manta` CLI entry.
await Promise.all([
  ...Object.values(MANTAD_CHILD_ENTRY_POINTS).map((entry) =>
    build({
      ...MANTAD_COMMONJS_MODULE_OPTIONS,
      entryPoints: [join(ROOT, entry)],
      bundle: true,
      platform: 'node',
      target: MANTAD_SERVER_BUILD_TARGET,
      format: 'cjs',
      outfile: join(outDir, mantadChildOutputFilename(entry)),
      external: MANTAD_EXTERNAL_MODULES,
      plugins: MANTAD_BUNDLE_PLUGINS,
      minify: true,
      sourcemap: false,
      define: {
        ...MANTAD_COMMONJS_MODULE_OPTIONS.define,
        'process.env.NODE_ENV': '"production"'
      },
      logLevel: 'error'
    })
  ),
  buildMantadCli(join(outDir, MANTAD_CLI_ENTRY_FILENAME))
])
const { version: cliVersion } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const cliPackagePath = join(outDir, MANTAD_CLI_PACKAGE_FILENAME)
mkdirSync(dirname(cliPackagePath), { recursive: true })
writeFileSync(
  cliPackagePath,
  `${JSON.stringify({ type: 'commonjs', private: true, version: cliVersion, commit: resolveBuildSourceCommit() })}\n`
)
writeFileSync(join(outDir, MANTAD_SERVER_TARGET_FILENAME), `${serverTarget}\n`)

// 3b. On Windows targets, stage N-API addons, `bin/manta.exe`, and bundled ConPTY (`bin/conpty/{conpty.dll,OpenConsole.exe}`).
if (isWindowsTarget) {
  stageMantadWindowsProcessTree(ROOT, outDir, buildTargetKey)
  stageMantadWindowsSecurity(ROOT, outDir, buildTargetKey)
  stageMantadWindowsRegistry(ROOT, outDir, buildTargetKey)
  stageMantadWindowsCliLauncher(ROOT, outDir, buildTargetKey)
  verifyNativeBinaryFormat(
    join(outDir, ...MANTAD_WINDOWS_CLI_LAUNCHER_FILENAME.split('/')),
    'win32',
    targetArch
  )
  const conptySourceDir = windowsConptyRuntimeDir(
    join(ROOT, 'node_modules', 'node-pty'),
    targetArch
  )
  const conptyDestDir = join(outDir, 'bin', 'conpty')
  mkdirSync(conptyDestDir, { recursive: true })
  for (const conptyFile of ['conpty.dll', 'OpenConsole.exe']) {
    const dest = join(conptyDestDir, conptyFile)
    copyFileSync(join(conptySourceDir, conptyFile), dest)
    verifyNativeBinaryFormat(
      dest,
      'win32',
      targetArch,
      conptyFile.endsWith('.dll') ? { peType: 'dll' } : {}
    )
  }
}

// 4. Stage static runtime assets (emoji shortcodes, ripgrep + licenses, computer-use runtimes, mobile-web, native-chat visuals).
const emojiDest = join(outDir, MANTAD_EMOJI_SHORTCODE_DATASET)
mkdirSync(dirname(emojiDest), { recursive: true })
copyFileSync(join(ROOT, 'src/shared/text/emojibase-en-shortcodes.json'), emojiDest)
const [, ripgrepPlatform, ripgrepName] = mantadRipgrepArtifact(buildTargetKey).split('/')
const ripgrepSrc = join(
  ROOT,
  'node_modules',
  '@vscode',
  'ripgrep-universal',
  'bin',
  ripgrepPlatform,
  ripgrepName
)
if (!existsSync(ripgrepSrc)) {
  throw new Error(
    `[build-mantad-bun] Required ripgrep binary missing for ${serverTarget}: ${ripgrepSrc}`
  )
}
const ripgrepDir = join(outDir, 'ripgrep', ripgrepPlatform)
mkdirSync(ripgrepDir, { recursive: true })
const ripgrepDest = join(ripgrepDir, ripgrepName)
copyFileSync(ripgrepSrc, ripgrepDest)
if (!isWindowsTarget) {
  chmodSync(ripgrepDest, 0o755)
}
verifyNativeBinaryFormat(ripgrepDest, targetPlatform, targetArch, formatOptions)
cpSync(join(ROOT, 'resources', 'licenses', 'ripgrep'), join(outDir, 'ripgrep', 'licenses'), {
  recursive: true
})
cpSync(join(ROOT, 'resources', 'native-chat-visuals'), join(outDir, 'native-chat-visuals'), {
  recursive: true
})
for (const artifact of MANTAD_COMPUTER_USE_RUNTIME_ARTIFACTS) {
  mkdirSync(dirname(join(outDir, artifact)), { recursive: true })
  copyFileSync(join(ROOT, 'native', ...artifact.split('/')), join(outDir, ...artifact.split('/')))
}
let stagedAgentBrowserFilename = null
if (process.env.MANTAD_OMIT_AGENT_BROWSER === '0') {
  const browserLibc = targetLibc ?? 'glibc'
  const browserName = mantadAgentBrowserNativeName(targetPlatform, targetArch, browserLibc)
  const browserSrc = join(
    ROOT,
    ...agentBrowserDependencyBinaryPath(targetPlatform, targetArch, browserLibc)
  )
  if (existsSync(browserSrc)) {
    const browserDest = join(outDir, browserName)
    copyFileSync(browserSrc, browserDest)
    if (!isWindowsTarget) {
      chmodSync(browserDest, 0o755)
    }
    // agent-browser has no win32-arm64 build; Windows ARM64 runs the x64 one.
    const browserArch = isWindowsTarget ? 'x64' : targetArch
    verifyNativeBinaryFormat(browserDest, targetPlatform, browserArch, formatOptions)
    stagedAgentBrowserFilename = browserName
  }
}
if (existsSync(join(ROOT, 'out', 'mobile-web', 'manifest.json'))) {
  stageMantadMobileWebBundle(outDir)
}

// Compute `.version` after all staged assets are in place (covers CLI, workers, addons, and assets
// even when `out/mobile-web/manifest.json` is absent).
const fullVersion = computeMantadFullVersion(outDir, {
  target: serverTarget,
  agentBrowserFilename: stagedAgentBrowserFilename,
  standalone: true
})
writeFileSync(join(outDir, MANTAD_VERSION_FILENAME), `${fullVersion}\n`)

console.log(
  `[build-mantad-bun] Built Bun standalone mantad in ${outDir} (target=${effectiveBunTarget ?? buildTargetKey}, aot=${enableAot ? 'on' : 'off'}, aotOrder=${aotOrderConfig.useAotOrder ? 'on' : 'off'}, trim=${enableTrim ? 'on' : 'off'}, buildHash=${buildHash})`
)

// 5. Optional end-to-end smoke test (boots the compiled binary from an empty temp cwd).
if (shouldSmoke) {
  if (!isHostTarget) {
    console.log(`[build-mantad-bun] Skipping --smoke for non-host target ${serverTarget}.`)
    process.exit(0)
  }
  const isolatedCwd = mkdtempSync(join(tmpdir(), 'mantad-bun-smoke-'))
  try {
    const expectedBuildHash = buildHash
    const hashFile = readFileSync(join(outDir, '.build-hash'), 'utf8').trim()
    if (hashFile !== expectedBuildHash) {
      throw new Error(`.build-hash mismatch: got ${hashFile}, expected ${expectedBuildHash}`)
    }
    const versionCheck = spawnSync(mantadBinPath, ['--version'], {
      cwd: isolatedCwd,
      encoding: 'utf8',
      timeout: SMOKE_PROBE_TIMEOUT_MS
    })
    if (
      versionCheck.error ||
      versionCheck.status !== 0 ||
      versionCheck.stdout.trim() !== fullVersion
    ) {
      throw new Error(
        `Version check failed (expected ${fullVersion}): status=${versionCheck.status} signal=${versionCheck.signal} error=${versionCheck.error?.message ?? 'none'} stdout=${versionCheck.stdout} stderr=${versionCheck.stderr}`
      )
    }
    const cliVersionCheck = spawnSync(mantadBinPath, ['--manta-internal-child', 'cli', '--version'], {
      cwd: isolatedCwd,
      encoding: 'utf8',
      timeout: SMOKE_PROBE_TIMEOUT_MS
    })
    if (
      cliVersionCheck.error ||
      cliVersionCheck.status !== 0 ||
      cliVersionCheck.stdout.trim() !== rootPackageVersion
    ) {
      throw new Error(
        `Internal CLI version check failed (expected ${rootPackageVersion}): status=${cliVersionCheck.status} signal=${cliVersionCheck.signal} error=${cliVersionCheck.error?.message ?? 'none'} stdout=${cliVersionCheck.stdout} stderr=${cliVersionCheck.stderr}`
      )
    }
    const sqliteVersion = verifyMantadSqlite(mantadBinPath, {
      cwd: isolatedCwd,
      timeout: SMOKE_PROBE_TIMEOUT_MS
    })
    const ownerAdmissionCheck = spawnSync(
      mantadBinPath,
      ['--manta-internal-child', 'owner-admission', '[]'],
      {
        cwd: isolatedCwd,
        encoding: 'utf8',
        timeout: SMOKE_PROBE_TIMEOUT_MS
      }
    )
    if (
      ownerAdmissionCheck.error ||
      ownerAdmissionCheck.status !== 0 ||
      ownerAdmissionCheck.stdout.trim() !== 'CLEAR'
    ) {
      throw new Error(
        `Internal owner-admission check failed: status=${ownerAdmissionCheck.status} stdout=${ownerAdmissionCheck.stdout} stderr=${ownerAdmissionCheck.stderr}`
      )
    }
    const preflight = spawnSync(mantadBinPath, ['--mantad-native-preflight'], {
      cwd: isolatedCwd,
      encoding: 'utf8',
      timeout: SMOKE_PROBE_TIMEOUT_MS
    })
    if (preflight.error || preflight.status !== 0 || !preflight.stdout.includes('"status":"ok"')) {
      throw new Error(
        `Native preflight failed (status=${preflight.status} signal=${preflight.signal} error=${preflight.error?.message ?? 'none'}): ${preflight.stdout} ${preflight.stderr}`
      )
    }
    const loadCheck = spawnSync(mantadBinPath, ['--mantad-smoke-load-check'], {
      cwd: isolatedCwd,
      encoding: 'utf8',
      timeout: SMOKE_PROBE_TIMEOUT_MS
    })
    if (loadCheck.error || loadCheck.status !== 0) {
      throw new Error(
        `Smoke load check failed (status=${loadCheck.status} signal=${loadCheck.signal} error=${loadCheck.error?.message ?? 'none'}): ${loadCheck.stdout} ${loadCheck.stderr}`
      )
    }
    const userDataDir = join(isolatedCwd, 'user-data')
    mkdirSync(userDataDir, { recursive: true })
    await new Promise((resolveSmoke, rejectSmoke) => {
      const child = spawn(mantadBinPath, ['--port', '0', '--json', '--no-pairing'], {
        cwd: isolatedCwd,
        env: { ...process.env, MANTA_USER_DATA: userDataDir },
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let stdout = ''
      let stderr = ''
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          child.kill('SIGKILL')
          rejectSmoke(
            new Error(`mantad serve readiness timed out.\nstdout: ${stdout}\nstderr: ${stderr}`)
          )
        }
      }, 15_000)
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8')
        if (!settled && stdout.includes('"manta_server_ready"')) {
          settled = true
          clearTimeout(timer)
          const readyLine = stdout.split('\n').find((line) => line.includes('"manta_server_ready"'))
          const ready = readyLine ? JSON.parse(readyLine) : null
          if (ready?.health?.terminalDaemon?.state !== 'live') {
            child.kill('SIGKILL')
            rejectSmoke(new Error(`Expected live terminalDaemon in readiness JSON: ${readyLine}`))
            return
          }
          if (ready?.health?.buildHash !== expectedBuildHash) {
            child.kill('SIGKILL')
            rejectSmoke(
              new Error(
                `Readiness buildHash mismatch: got ${String(ready?.health?.buildHash)}, expected ${expectedBuildHash}`
              )
            )
            return
          }
          if (stderr.includes('entry not found') || stderr.includes('journal-database-open')) {
            child.kill('SIGKILL')
            rejectSmoke(new Error(`Unexpected startup error during Bun mantad boot:\n${stderr}`))
            return
          }
          child.kill('SIGTERM')
          const shutdownTimer = setTimeout(() => {
            child.kill('SIGKILL')
            rejectSmoke(
              new Error(
                `mantad serve did not exit within ${SMOKE_SHUTDOWN_TIMEOUT_MS}ms after SIGTERM.\nstdout: ${stdout}\nstderr: ${stderr}`
              )
            )
          }, SMOKE_SHUTDOWN_TIMEOUT_MS)
          child.once('exit', () => {
            clearTimeout(shutdownTimer)
            resolveSmoke()
          })
        }
      })
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8')
      })
      child.once('exit', (code) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          rejectSmoke(
            new Error(
              `mantad serve exited early (code=${code}).\nstdout: ${stdout}\nstderr: ${stderr}`
            )
          )
        }
      })
    })
    console.log(
      `[build-mantad-bun] Smoke test PASSED (sqlite ${sqliteVersion} + preflight + load-check + live \`mantad serve\`).`
    )
  } finally {
    // On Windows the killed server's children can hold this folder briefly.
    rmSync(isolatedCwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}
