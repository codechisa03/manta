import {
  MANTAD_NODE_RUNTIME_DIR_PREFIX,
  MANTAD_NODE_RUNTIME_POSIX_EXECUTABLE,
  MANTAD_RUNTIMES_DIRNAME
} from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import { MANTAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/mantad-distribution/mantad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { RELAY_REMOTE_DIR } from './remote-install-root'
import { MANTAD_MACHINE_HOMES_DIRNAME } from '../host-state/mantad-machine-home'

/** POSIX shell glob words for mantad's pinned Node runtimes; machine homes may hold other architectures, so callers must self-test each match. */
export function mantadPosixNodeRuntimeGlobs(): [string, string] {
  const store = `${RELAY_REMOTE_DIR}/${MANTAD_RUNTIMES_DIRNAME}/${MANTAD_NODE_RUNTIME_DIR_PREFIX}`
  const executable = `/${MANTAD_NODE_RUNTIME_POSIX_EXECUTABLE}`
  const machineStores = `${RELAY_REMOTE_DIR}/${MANTAD_MACHINE_HOMES_DIRNAME}/`
  return [
    `"$HOME"/${quotePosixShell(store)}*${quotePosixShell(executable)}`,
    `"$HOME"/${quotePosixShell(machineStores)}*/${quotePosixShell(store)}*${quotePosixShell(executable)}`
  ]
}

/** POSIX shell glob words for installed standalone Bun `mantad` slots (used by stdio bridge when no Node store is present). */
export function mantadPosixStandaloneBinaryGlobs(): [string, string] {
  const base = `${RELAY_REMOTE_DIR}/`
  const executable = `/${MANTAD_STANDALONE_POSIX_EXECUTABLE}`
  const machineStores = `${RELAY_REMOTE_DIR}/${MANTAD_MACHINE_HOMES_DIRNAME}/`
  return [
    `"$HOME"/${quotePosixShell(base)}*${quotePosixShell(executable)}`,
    `"$HOME"/${quotePosixShell(machineStores)}*/${quotePosixShell(base)}*${quotePosixShell(executable)}`
  ]
}
