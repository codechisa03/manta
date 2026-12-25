/** The host's own memory of which runtime its server may use, so every client and supervisor agrees. */
import {
  emptyMantadRuntimeFallbackState,
  mayRunMantadOnBun,
  MANTAD_RUNTIME_FALLBACK_FILENAME,
  mantadRuntimePairOf,
  mantadSlotToRun,
  parseMantadRuntimeFallbackState,
  recordMantadBunFailure,
  withMantadRuntimePair,
  type MantadBunFailure,
  type MantadRuntimeFallbackState,
  type MantadRuntimePair
} from '../../../shared/remote-runtime/mantad-distribution/mantad-runtime-fallback'
import { isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { RELAY_REMOTE_DIR } from '../install/remote-install-root'
import {
  readBoundedMantadRemoteRecord,
  writeAtomicMantadRemoteRecord
} from '../install/mantad-remote-record-file'
import type { MantadRemoteExecTarget } from '../install/mantad-remote-runtime-control'
import { withNodeFallbackVersion, type MantadActivationRecord } from './mantad-activation-record'
import {
  readMantadActivationRecordStrict,
  writeMantadActivationRecord
} from './mantad-activation-record-store'

/** How the bounded reader reports a file it will not return. */
const UNREADABLE_RECORD_EXIT = 65
const MAX_STATE_BYTES = 64 * 1024

type FallbackTarget = MantadRemoteExecTarget & { remoteHome: string }

function statePath(target: FallbackTarget): string {
  return joinRemotePath(
    target.host,
    target.remoteHome,
    RELAY_REMOTE_DIR,
    MANTAD_RUNTIME_FALLBACK_FILENAME
  )
}

/** Null when the file is damaged or newer than this build; absent means Bun never ran here. Linux only. */
export async function readMantadRuntimeFallbackState(
  target: FallbackTarget
): Promise<MantadRuntimeFallbackState | null> {
  if (target.host.os !== 'linux') {
    return emptyMantadRuntimeFallbackState()
  }
  let read
  try {
    read = await readBoundedMantadRemoteRecord(target, statePath(target), MAX_STATE_BYTES)
  } catch (error) {
    // Only the host's own refusal, such as an oversized file, says the record itself is unusable.
    if (isSshCommandExitError(error) && error.exitCode === UNREADABLE_RECORD_EXIT) {
      return null
    }
    throw error
  }
  return read.state === 'absent'
    ? emptyMantadRuntimeFallbackState()
    : parseMantadRuntimeFallbackState(read.raw)
}

function writeState(target: FallbackTarget, state: MantadRuntimeFallbackState): Promise<void> {
  return writeAtomicMantadRemoteRecord(
    target,
    statePath(target),
    `${JSON.stringify(state, null, 2)}\n`
  )
}

/** Under the activation fence, once the Node slot passed its load check here. False when this host must stay off that Bun. */
export async function recordMantadRuntimePair(
  target: FallbackTarget,
  pair: MantadRuntimePair
): Promise<boolean> {
  const record = await readMantadActivationRecordStrict(target)
  const state = await readMantadRuntimeFallbackState(target)
  // Read again here: another desktop may have seen this Bun fail while the slots were uploading.
  if (!state || !mayRunMantadOnBun(state, pair.bunRuntime)) {
    return false
  }
  await writeState(target, withMantadRuntimePair(state, pair, [record.active, record.previous]))
  return true
}

/** Returns the state to act on even when it could not be saved: a full disk must not keep a broken build. */
export async function noteMantadBunFailure(
  target: FallbackTarget,
  bun: string,
  failure: MantadBunFailure,
  onUnsaved: (error: unknown) => void,
  /** What this run could not save earlier, so its crashes still add up on a full disk. */
  unsaved: Pick<MantadRuntimeFallbackState, 'crashes' | 'failed'> | null = null,
  now = Date.now()
): Promise<{ state: MantadRuntimeFallbackState; leavesBun: boolean } | null> {
  const read = await readMantadRuntimeFallbackState(target)
  const before =
    read && unsaved ? { ...read, crashes: unsaved.crashes, failed: unsaved.failed } : read
  if (!before || !mantadRuntimePairOf(before, bun)) {
    return null
  }
  const state = recordMantadBunFailure(before, bun, failure, now)
  if (state !== before) {
    await writeState(target, state).catch(onUnsaved)
  }
  return { state, leavesBun: state.failed !== before.failed }
}

/** Under the activation fence, with the Bun server proven stopped. Null when this slot is not to be replaced. */
export async function moveMantadRecordToNode(
  target: FallbackTarget,
  state: MantadRuntimeFallbackState,
  bun: string,
  now = new Date()
): Promise<MantadActivationRecord | null> {
  const record = await readMantadActivationRecordStrict(target)
  const node = mantadSlotToRun(state, bun)
  if (record.active !== bun || node === bun) {
    return null
  }
  const moved = withNodeFallbackVersion(record, node, now)
  await writeMantadActivationRecord(target, moved)
  return moved
}

/** Node slots the record cannot name, but its Bun slots need at once when they fail. Null keeps every slot. */
export async function mantadRuntimePartnerPins(
  target: FallbackTarget,
  record: Pick<MantadActivationRecord, 'active' | 'previous'>
): Promise<string[] | null> {
  const state = await readMantadRuntimeFallbackState(target)
  return (
    state?.pairs
      .filter(({ bun }) => bun === record.active || bun === record.previous)
      .map(({ node }) => node) ?? null
  )
}
