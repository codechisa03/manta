import {
  MANTAD_BUILD_TARGET_FILENAME,
  MANTAD_LAUNCHER_FILENAME,
  MANTAD_SERVER_ENTRY_FILENAME,
  MANTAD_NODE_RUNTIME_DIR_PREFIX,
  MANTAD_NODE_RUNTIME_MARKER_FILENAME,
  MANTAD_NODE_RUNTIME_POSIX_EXECUTABLE,
  MANTAD_RUNTIMES_DIRNAME,
  mantadBunRuntimeFilename
} from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import { MANTAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/mantad-distribution/mantad-standalone-executable'
import { assertPosixMantadHost } from './mantad-remote-host-support'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

// Assign the long slot path once to reduce command size on the wire.
function assignMantadSlot(directory: string): string {
  return `mantad_slot=${quotePosixShell(directory.replace(/\/+$/, ''))}; `
}

// Rollback must still accept legacy single-entry slots; standalone binaries need no script entry.
export function selectMantadSlotEntryCommand(host: RemoteHostPlatform, directory: string): string {
  assertPosixMantadHost(host)
  const standalone = `"$mantad_slot"/${quotePosixShell(MANTAD_STANDALONE_POSIX_EXECUTABLE)}`
  const server = `"$mantad_slot"/${quotePosixShell(MANTAD_SERVER_ENTRY_FILENAME)}`
  const launcher = `"$mantad_slot"/${quotePosixShell(MANTAD_LAUNCHER_FILENAME)}`
  return (
    `${assignMantadSlot(directory)}` +
    `if [ -x ${standalone} ]; then mantad_entry=; ` +
    `elif [ -f ${server} ]; then mantad_entry=${server}; else mantad_entry=${launcher}; fi`
  )
}

/** Set $mantad_runtime or exit 78; callers decide what an absent marker means. */
export function mantadNodeSlotRuntimeCommand(
  host: RemoteHostPlatform,
  directory: string,
  dirVar?: string
): string {
  assertPosixMantadHost(host)
  const slotVar = dirVar ?? 'mantad_slot'
  const nodeMarker = `"$${slotVar}"/${quotePosixShell(MANTAD_NODE_RUNTIME_MARKER_FILENAME)}`
  const nodeRuntimePrefix = `"\${${slotVar}%/*}"/${quotePosixShell(
    `${MANTAD_RUNTIMES_DIRNAME}/${MANTAD_NODE_RUNTIME_DIR_PREFIX}`
  )}`
  const nodeExecutable = quotePosixShell(`/${MANTAD_NODE_RUNTIME_POSIX_EXECUTABLE}`)
  return (
    `${dirVar ? '' : assignMantadSlot(directory)}mantad_node_sha=$(cat ${nodeMarker}) || exit 78; ` +
    // The digest becomes a path segment; reject non-SHA256 values.
    // Leading ( keeps the case pattern parseable inside command substitution.
    'case "$mantad_node_sha" in ("" | *[!0-9a-f]*) exit 78;; esac; ' +
    '[ "${#mantad_node_sha}" -eq 64 ] || exit 78; ' +
    `mantad_runtime=${nodeRuntimePrefix}"$mantad_node_sha"${nodeExecutable}; ` +
    '[ -x "$mantad_runtime" ] || exit 78; '
  )
}

/** Keeps address space small under RLIMIT_AS: undici's WASM memory otherwise reserves 4-9 GiB (#37538).
 * Caps any WASM memory in mantad at 64 MiB. Pinned Node only: older host Node rejects the flag. */
const MANTAD_PINNED_NODE_FLAGS = '--disable-wasm-trap-handler --wasm-max-mem-pages=1024'

/** Also sets $mantad_runtime_flags. Legacy host Node fallback must never hide an incomplete Node or Bun slot. */
export function selectMantadSlotRuntimeCommand(
  host: RemoteHostPlatform,
  directory: string,
  legacyNodePath: string,
  options: { dirVar?: string } = {}
): string {
  assertPosixMantadHost(host)
  const inDir = (name: string): string =>
    options.dirVar
      ? `"$${options.dirVar}"/${quotePosixShell(name)}`
      : quotePosixShell(joinRemotePath(host, directory, name))
  const standalone = inDir(MANTAD_STANDALONE_POSIX_EXECUTABLE)
  const nodeMarker = inDir(MANTAD_NODE_RUNTIME_MARKER_FILENAME)
  const runtime = inDir(mantadBunRuntimeFilename(host.os))
  const target = inDir(MANTAD_BUILD_TARGET_FILENAME)
  return (
    // One compound command: launch chains it with && after cd.
    `if [ -x ${standalone} ]; then mantad_runtime=${standalone}; mantad_runtime_flags=; ` +
    `elif [ -e ${nodeMarker} ]; then ${mantadNodeSlotRuntimeCommand(host, directory, options.dirVar)}` +
    `mantad_runtime_flags=${quotePosixShell(MANTAD_PINNED_NODE_FLAGS)}; ` +
    `elif [ -e ${target} ] || [ -e ${runtime} ]; then ` +
    `[ -x ${runtime} ] || exit 78; mantad_runtime=${runtime}; mantad_runtime_flags=; ` +
    `else mantad_runtime=${quotePosixShell(legacyNodePath)}; mantad_runtime_flags=; fi`
  )
}
