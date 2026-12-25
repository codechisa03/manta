/** Chooses between a Bun slot and the Node slot of the same version installed beside it. */
import {
  mantadRuntimePairOf,
  mantadSlotToRun
} from '../../../../shared/remote-runtime/mantad-distribution/mantad-runtime-fallback'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  moveMantadRecordToNode,
  noteMantadBunFailure,
  readMantadRuntimeFallbackState,
  withMantadActivationLock
} from '../../../../main/managed-server/mantad-serve-update-runtime'
import {
  resolveSupervisedMantadSlot,
  type ResolvedActiveMantadSlot,
  type SupervisedMantadBootOptions
} from './serve-mantad-slot-resolution'

/** Null for a slot without a usable Node partner, which boots as it always has. */
export async function chooseSupervisedMantadRuntime(
  options: SupervisedMantadBootOptions,
  active: string,
  appVersion: string,
  missing: string | null
): Promise<
  | { kind: 'node'; slot: ResolvedActiveMantadSlot }
  | { kind: 'bun'; node: ResolvedActiveMantadSlot }
  | null
> {
  const target = { conn: options.conn, host: options.host, remoteHome: options.userDataPath }
  const unsaved = (error: unknown): void =>
    options.log?.(`[serve] Could not save the server's runtime choice: ${errorMessage(error)}`)
  try {
    let state = await readMantadRuntimeFallbackState(target)
    if (state && options.unsavedVerdict) {
      state = { ...state, failed: options.unsavedVerdict }
    }
    const pair = state && mantadRuntimePairOf(state, active)
    if (!state || !pair) {
      return null
    }
    const node = await resolveSupervisedMantadSlot(options, pair.node, appVersion, () => {})
    if (!node) {
      return null
    }
    if (missing) {
      const reason = `Its slot is missing ${missing}.`
      const noted = await noteMantadBunFailure(
        target,
        active,
        { kind: 'conclusive', reason },
        unsaved
      )
      state = noted?.state ?? state
    }
    if (mantadSlotToRun(state, active) === active) {
      return { kind: 'bun', node }
    }
    const decided = state
    options.log?.(
      `[serve] Bun server ${active} is not used on this host: ${decided.failed?.reason ?? ''} Running Node server ${pair.node}.`
    )
    // The choice itself is already saved, so an unwritable record only repeats this at the next boot.
    await withMantadActivationLock(
      target,
      () => moveMantadRecordToNode(target, decided, active),
      () => null
    ).catch(unsaved)
    return { kind: 'node', slot: node }
  } catch (error) {
    options.log?.(`[serve] Could not read the server's runtime choice: ${errorMessage(error)}`)
    return null
  }
}
