/** Files the standalone server and its `manta serve --supervise` parent exchange across a cutover. */
import { join } from 'node:path'
import type { MantadHealth } from '../mantad-distribution/mantad-health-types'

export const MANTAD_REMOTE_DIRNAME = '.manta-remote'
export const MANTAD_PENDING_ACTIVATION_FILENAME = 'mantad-pending-activation.json'
export const MANTAD_UPDATE_NOTICE_FILENAME = 'mantad-update-notice.json'

/** Version-stable slot files; a newer tarball's full manifest is unknown to an older supervisor. */
export const MANTAD_TARBALL_CORE_ARTIFACTS: readonly string[] = [
  'mantad.js',
  'mantad-server.js',
  'out/cli/index.js',
  'out/package.json',
  'daemon-entry.js',
  '.version',
  '.runtime-node'
]

/** Version-stable slot files for standalone Bun server tarballs (zero pinned Node). */
export const MANTAD_STANDALONE_TARBALL_CORE_ARTIFACTS: readonly string[] = [
  'mantad',
  'bin/manta-terminal-host',
  'bin/manta-sidecar',
  'bin/journal-file-lock',
  'out/cli/index.js',
  'out/package.json',
  'daemon-entry.js',
  '.version',
  '.build-hash'
]

type MantadServerTarballIdentity = { appVersion: string; mantadVersion: string; target: string }

export type MantadServerTarballManifest =
  | (MantadServerTarballIdentity & { runtime: 'node'; nodeVersion: string })
  | (MantadServerTarballIdentity & {
      runtime: 'standalone-bun'
      /** The Bun version compiled in, and the Node build of the same release packed beside it. */
      bunVersion?: string
      fallback?: { mantadVersion: string; nodeVersion: string }
    })

export type MantadPendingActivationIntent = {
  schemaVersion: 1
  candidateVersion: string
  candidateAppVersion: string
  buildHash: string
  fromVersion: string
  requestedAt: string
  incumbentPid: number
}

/** Left by the supervisor for whichever server runs next, so a client waiting on `targetVersion` learns it failed. */
export type MantadUpdateFailureNotice = {
  schemaVersion: 1
  failurePhase: 'install'
  targetVersion: string
  message: string
  failedAt: string
}

export function mantadPendingActivationPath(userDataPath: string): string {
  return join(userDataPath, MANTAD_REMOTE_DIRNAME, MANTAD_PENDING_ACTIVATION_FILENAME)
}

export function mantadUpdateNoticePath(userDataPath: string): string {
  return join(userDataPath, MANTAD_REMOTE_DIRNAME, MANTAD_UPDATE_NOTICE_FILENAME)
}

/** Parses the tarball's `VERSION` file; null means it is not one this build understands. */
export function parseMantadServerTarballManifest(raw: string): MantadServerTarballManifest | null {
  const fields = new Map<string, string>()
  for (const line of raw.split(/\r?\n/u)) {
    const match = /^(\S+)\s+(\S.*)$/u.exec(line.trim())
    if (match) {
      // A repeated key is ambiguous about which build this is.
      if (fields.has(match[1])) {
        return null
      }
      fields.set(match[1], match[2].trim())
    }
  }
  const appVersion = fields.get('manta')
  const mantadVersion = fields.get('mantad')
  const target = fields.get('target')
  const nodeVersion = fields.get('node')
  const runtime = fields.get('runtime')
  if (!appVersion || !mantadVersion || !target) {
    return null
  }
  if (runtime === undefined && nodeVersion) {
    return { runtime: 'node', appVersion, mantadVersion, target, nodeVersion }
  }
  if (runtime !== 'standalone-bun' || nodeVersion !== undefined) {
    return null
  }
  const bunVersion = fields.get('bun')
  const fallbackMantad = fields.get('fallback-mantad')
  const fallbackNode = fields.get('fallback-node')
  return {
    runtime,
    appVersion,
    mantadVersion,
    target,
    ...(bunVersion ? { bunVersion } : {}),
    ...(fallbackMantad && fallbackNode
      ? { fallback: { mantadVersion: fallbackMantad, nodeVersion: fallbackNode } }
      : {})
  }
}

function parseRecord(raw: string): Map<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? new Map(Object.entries(parsed))
      : null
  } catch {
    return null
  }
}

function text(fields: Map<string, unknown>, key: string, pattern = /\S/u): string | null {
  const value = fields.get(key)
  return typeof value === 'string' && pattern.test(value) ? value : null
}

export function parseMantadPendingActivationIntent(
  raw: string
): MantadPendingActivationIntent | null {
  const fields = parseRecord(raw)
  if (!fields || fields.get('schemaVersion') !== 1) {
    return null
  }
  const candidateVersion = text(fields, 'candidateVersion', /^\d+\.\d+\.\d+\+[a-f0-9]{12}$/u)
  const candidateAppVersion = text(fields, 'candidateAppVersion')
  const buildHash = text(fields, 'buildHash', /^[a-f0-9]{16}$/u)
  const fromVersion = text(fields, 'fromVersion')
  const requestedAt = text(fields, 'requestedAt')
  const incumbentPid = fields.get('incumbentPid')
  if (
    !candidateVersion ||
    !candidateAppVersion ||
    !buildHash ||
    !fromVersion ||
    !requestedAt ||
    typeof incumbentPid !== 'number' ||
    !Number.isSafeInteger(incumbentPid) ||
    incumbentPid <= 0
  ) {
    return null
  }
  return {
    schemaVersion: 1,
    candidateVersion,
    candidateAppVersion,
    buildHash,
    fromVersion,
    requestedAt,
    incumbentPid
  }
}

/** Set on a foreground server child whose supervisor holds its IPC channel: losing it stops the child. */
export const MANTA_SERVE_SUPERVISOR_IPC_ENV = 'MANTA_SERVE_SUPERVISOR_IPC'
/** Names the cutover a candidate belongs to; it serves nothing until that cutover commits. */
export const MANTA_SERVE_CANDIDATE_TXN_ENV = 'MANTA_SERVE_CANDIDATE_TXN'
export const MANTAD_SUPERVISOR_IPC_VERSION = '1'
const SUPERVISOR_MESSAGE_TYPE = 'manta:serve-supervisor'

/** What this build's preflight declares about itself as an update candidate. */
export const MANTAD_CANDIDATE_COMMIT_PROOF = {
  supervisorIpc: MANTAD_SUPERVISOR_IPC_VERSION,
  heldIngress: true
} as const

/** False for a build that would serve, or take agent work, before its cutover commits. */
export function mantadCandidateAwaitsCommit(
  proof: { supervisorIpc: string; heldIngress: boolean } | undefined
): boolean {
  return proof?.supervisorIpc === MANTAD_SUPERVISOR_IPC_VERSION && proof.heldIngress
}

/** What a bound candidate proves privately to its supervisor before any client can see it. */
export type MantadCandidateBound = {
  pid: number
  runtimeId: string
  boundEndpoint: string | null
  health: MantadHealth
}

/** `arm` lets the candidate take the profile, `bound` reports it, `commit` lets it serve. */
export type MantadSupervisorMessage = { type: typeof SUPERVISOR_MESSAGE_TYPE; txn: string } & (
  | { kind: 'arm' | 'commit' }
  | { kind: 'bound'; bound: MantadCandidateBound }
)

export function mantadSupervisorMessage(
  txn: string,
  body: { kind: 'arm' | 'commit' } | { kind: 'bound'; bound: MantadCandidateBound }
): MantadSupervisorMessage {
  return { type: SUPERVISOR_MESSAGE_TYPE, txn, ...body }
}

/** Null for anything not addressed to this cutover, so a stale or foreign message cannot advance it. */
export function parseMantadSupervisorMessage(
  value: unknown,
  txn: string
): MantadSupervisorMessage | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const fields = new Map<string, unknown>(Object.entries(value))
  if (fields.get('type') !== SUPERVISOR_MESSAGE_TYPE || fields.get('txn') !== txn) {
    return null
  }
  const kind = fields.get('kind')
  if (kind === 'arm' || kind === 'commit') {
    return mantadSupervisorMessage(txn, { kind })
  }
  const bound = fields.get('bound')
  if (kind !== 'bound' || typeof bound !== 'object' || bound === null) {
    return null
  }
  const {
    pid,
    runtimeId,
    boundEndpoint,
    health
  }: Partial<Record<keyof MantadCandidateBound, unknown>> = bound
  if (
    typeof pid !== 'number' ||
    typeof runtimeId !== 'string' ||
    (boundEndpoint !== null && typeof boundEndpoint !== 'string') ||
    typeof health !== 'object' ||
    health === null
  ) {
    return null
  }
  return mantadSupervisorMessage(txn, {
    kind: 'bound',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: evaluateMantadActivation validates every health field it trusts before a commit.
    bound: { pid, runtimeId, boundEndpoint, health: health as MantadHealth }
  })
}
