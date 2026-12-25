import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { constants } from 'node:os'
import { spawnProcess } from '@manta/process-host'
import { isBunCompiledExecutable, resolveMantadInstallRoot } from '../host-runtime/mantad-app-paths'
import { MANTAD_EXIT_CONFIGURATION } from '../serve-startup/mantad-configuration-exit'
import {
  MANTAD_NODE_RUNTIME_MARKER_FILENAME,
  MANTAD_SERVER_TARGET_FILENAME,
  MANTAD_VERSION_FILENAME,
  mantadNodeRuntimeRelativePath
} from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import { mantadStandaloneExecutable } from '../../../shared/remote-runtime/mantad-distribution/mantad-standalone-executable'
import { NODE_RUNTIME_PIN, nodeRuntimeAsset } from '../../../shared/node-runtime/node-runtime-pin'

export class MantadBundledRuntimeError extends Error {}
export const MANTAD_BUNDLED_LAUNCHER_ENV = 'MANTA_BUNDLED_LAUNCHER_CHANNEL'

/** Null for unpackaged entries; reject torn/foreign runtime references in packaged slots. */
export function resolveBundledMantadRuntime(directory: string): string | null {
  const markerPath = join(directory, MANTAD_NODE_RUNTIME_MARKER_FILENAME)
  const targetPath = join(directory, MANTAD_SERVER_TARGET_FILENAME)
  const hasMarker = existsSync(markerPath)
  const hasTarget = existsSync(targetPath)
  if (!hasMarker && isBunCompiledExecutable()) {
    return join(directory, mantadStandaloneExecutable(process.platform))
  }
  if (!hasMarker && !hasTarget && !existsSync(join(directory, MANTAD_VERSION_FILENAME))) {
    return null
  }
  if (!hasTarget) {
    throw new MantadBundledRuntimeError('The bundled Manta runtime target is missing')
  }
  if (!hasMarker) {
    throw new MantadBundledRuntimeError('The bundled Manta runtime reference is missing')
  }
  const target = readFileSync(targetPath, 'utf8').trim()
  // Compat targets use the same Node version built for older glibc.
  const asset = nodeRuntimeAsset(target)
  if (!asset) {
    throw new MantadBundledRuntimeError(`The bundled Manta runtime target is invalid: ${target}`)
  }
  const executableSha256 = readFileSync(markerPath, 'utf8').trim()
  // Validate the exact runtime pin: this marker becomes a path segment.
  if (executableSha256 !== asset.executableSha256) {
    throw new MantadBundledRuntimeError(
      `The bundled Manta runtime reference does not name Node ${NODE_RUNTIME_PIN.version}`
    )
  }
  const runtime = join(directory, ...mantadNodeRuntimeRelativePath(target, executableSha256))
  if (!existsSync(runtime)) {
    throw new MantadBundledRuntimeError('The bundled Manta runtime is missing')
  }
  return runtime
}

export function resolveBundledMantadSlot(script = process.argv[1]): string {
  return resolveMantadInstallRoot(
    isBunCompiledExecutable(script) ? script : script && realpathSync(script)
  )
}

export function isRunningAsBundledMantadRuntime(directory: string): boolean {
  const runtime = resolveBundledMantadRuntime(directory)
  return runtime !== null && realpathSync(process.execPath) === realpathSync(runtime)
}

/** Reject substituted runtimes before opening profile state. */
export function assertMantadServerRuntime(): void {
  if (isBunCompiledExecutable()) {
    return
  }
  // Older node:sqlite builds truncate operation keys at the first NUL (nodejs/node#61954).
  const [major, minor] = process.versions.node.split('.').map(Number)
  const supported = (major === 24 && minor >= 16) || (major === 26 && minor >= 1) || major > 26
  if (!supported) {
    throw new MantadBundledRuntimeError(
      `The Manta server cannot use Node.js ${process.versions.node}. Use Node.js 24.16 or later in the 24.x line, or Node.js 26.1 or newer.`
    )
  }
  const directory = resolveBundledMantadSlot()
  const runtime = resolveBundledMantadRuntime(directory)
  if (runtime && !isRunningAsBundledMantadRuntime(directory)) {
    throw new MantadBundledRuntimeError('Start the Manta server with its bundled Node.js runtime')
  }
  if (runtime && process.versions.node !== NODE_RUNTIME_PIN.version) {
    throw new MantadBundledRuntimeError(
      `The bundled Manta runtime must be Node ${NODE_RUNTIME_PIN.version}`
    )
  }
}

/** Hand old service commands to pinned Node before they can open profile state. */
export function handoffToBundledMantad(): boolean {
  const script = process.argv[1]
  if (!script) {
    return false
  }
  const entry = realpathSync(script)
  const runtime = resolveBundledMantadRuntime(dirname(entry))
  if (!runtime) {
    return false
  }
  if (realpathSync(process.execPath) === realpathSync(runtime)) {
    if (process.versions.node !== NODE_RUNTIME_PIN.version) {
      throw new MantadBundledRuntimeError(
        `The bundled Manta runtime must be Node ${NODE_RUNTIME_PIN.version}`
      )
    }
    return false
  }
  const child = spawnProcess({
    program: runtime,
    args: [entry, ...process.argv.slice(2)],
    env: { ...process.env, [MANTAD_BUNDLED_LAUNCHER_ENV]: '1' },
    // Detach so Windows child jobs cannot kill the runtime before launcher-disconnect cleanup.
    detached: true,
    stdio: ['inherit', 'inherit', 'inherit', 'ipc']
  })
  // Node resets nohup; stop through INT/TERM or owner loss instead.
  const ignoreHangup = (): void => {}
  if (process.platform !== 'win32') {
    process.on('SIGHUP', ignoreHangup)
  }
  const forwards = (['SIGINT', 'SIGTERM'] as const).map((signal) => {
    const forward = (): void => {
      if (process.platform === 'win32') {
        // Detached Windows children have their own console; disconnect allows durable shutdown.
        if (child.connected) {
          child.disconnect()
        }
      } else {
        child.kill(signal)
      }
    }
    process.on(signal, forward)
    return { signal, forward }
  })
  const cleanup = (): void => {
    process.off('SIGHUP', ignoreHangup)
    for (const { signal, forward } of forwards) {
      process.off(signal, forward)
    }
  }
  child.once('error', (error) => {
    cleanup()
    console.error('mantad: could not start the bundled runtime:', error.message)
    process.exit(MANTAD_EXIT_CONFIGURATION)
  })
  child.once('exit', (code, signal) => {
    cleanup()
    if (signal && process.platform !== 'win32') {
      process.kill(process.pid, signal)
      return
    }
    process.exit(code ?? (signal ? 128 + constants.signals[signal] : 1))
  })
  return true
}
