/** Resolves an installed slot to something a supervisor may start. */
import type { ServeRuntimeSelection } from '../../../../shared/remote-runtime/serve-supervisor/mantad-local-serve-selection'
import type { MantadRuntimeFallbackState } from '../../../../shared/remote-runtime/mantad-distribution/mantad-runtime-fallback'
import {
  MANTAD_STANDALONE_TARBALL_CORE_ARTIFACTS,
  MANTAD_TARBALL_CORE_ARTIFACTS
} from '../../../../shared/remote-runtime/serve-supervisor/mantad-supervised-update-handoff'
import type { MantadHostTransport } from '../../../../main/managed-server/install/mantad-host-transport'
import {
  computeRemoteInstallDir,
  isRemoteInstallComplete,
  MANTAD_INSTALL_MODEL
} from '../../../../main/managed-server/mantad-serve-update-runtime'
import type { RemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { resolveMantadSlotRuntime } from './serve-mantad-pinned-runtime'

export type ResolvedActiveMantadSlot = Extract<ServeRuntimeSelection, { kind: 'mantad' }> & {
  slotDir: string
  nodeSha256: string | null
  appVersion: string
}

export type SupervisedMantadBootBlocked = {
  kind: 'blocked'
  code: string
  /** The slot the record names as active, when one could be read. */
  slot: string | null
  /** Another run or a later attempt may clear it; otherwise an operator must. */
  retry: boolean
  diagnostic: string
}

export type SupervisedMantadBootOptions = {
  appRoot: string
  userDataPath: string
  conn: MantadHostTransport
  host: RemoteHostPlatform
  log?: (line: string) => void
  /** This run's runtime verdict, only while a full disk keeps it from being saved. */
  unsavedVerdict?: MantadRuntimeFallbackState['failed']
}

/** Null names what is missing through `onMissing`; a slot is usable only with its executable runtime. */
export async function resolveSupervisedMantadSlot(
  options: SupervisedMantadBootOptions,
  version: string,
  appVersion: string,
  onMissing: (what: string) => void
): Promise<ResolvedActiveMantadSlot | null> {
  const slotDir = computeRemoteInstallDir(MANTAD_INSTALL_MODEL, options.userDataPath, version)
  const resolved = await resolveMantadSlotRuntime(options, slotDir)
  if (!resolved) {
    onMissing('its runtime executable')
    return null
  }
  const required = resolved.isStandalone
    ? MANTAD_STANDALONE_TARBALL_CORE_ARTIFACTS
    : MANTAD_TARBALL_CORE_ARTIFACTS
  const complete = await isRemoteInstallComplete(
    options.conn,
    { ...MANTAD_INSTALL_MODEL, requiredArtifacts: () => [...required] },
    slotDir,
    options.host
  )
  if (!complete) {
    onMissing('a required slot file')
    return null
  }
  return {
    kind: 'mantad',
    runtime: resolved.runtime,
    entry: resolved.entry,
    version,
    slotDir,
    nodeSha256: resolved.nodeSha256,
    appVersion
  }
}
