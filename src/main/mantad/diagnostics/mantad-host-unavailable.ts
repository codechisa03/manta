// Remember repeatable deployment refusals per app version; host-fixable settings must be reprobed.

export class MantadHostUnsupportedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MantadHostUnsupportedError'
  }
}

export class MantadArtifactsUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MantadArtifactsUnavailableError'
  }
}

export class MantadStdioBridgeUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MantadStdioBridgeUnavailableError'
  }
}

export const MANTAD_TUNNEL_UNAVAILABLE_REASON = 'ssh_tunnel_unavailable'
export const MANTAD_WINDOWS_LAUNCH_REFUSED_CODE = 'mantad_windows_launch_refused'
export const MANTAD_WINDOWS_COMMAND_LINE_UNSAFE_CODE = 'mantad_windows_command_line_unsafe'

export type MantadHostUnavailableReason =
  | 'unsupported_host'
  | 'artifacts_unavailable'
  | 'libc_unidentified'
  | 'runtime_self_test'
  | 'runtime_missing_library'
  | 'runtime_noexec'
  | 'windows_build_unsupported'
  | 'windows_no_extractor'
  | 'security_software'
  | 'native_preflight'
  | typeof MANTAD_TUNNEL_UNAVAILABLE_REASON

const UNAVAILABLE_BY_ERROR_NAME: Record<string, MantadHostUnavailableReason> = {
  MantadHostUnsupportedError: 'unsupported_host',
  MantadArtifactsUnavailableError: 'artifacts_unavailable',
  MantadRemoteLaunchUnsupportedError: 'unsupported_host',
  UnidentifiedHostLibcError: 'libc_unidentified',
  RemoteNodeRuntimeSelfTestError: 'runtime_self_test',
  RemoteNodeRuntimeMissingLibraryError: 'runtime_missing_library',
  RemoteNodeRuntimeNoexecError: 'runtime_noexec',
  RemoteWindowsBuildUnsupportedError: 'windows_build_unsupported',
  RemoteNodeRuntimeNoExtractorError: 'windows_no_extractor',
  RemoteNodeRuntimeSecurityModifiedError: 'security_software',
  MantadStdioBridgeUnavailableError: MANTAD_TUNNEL_UNAVAILABLE_REASON,
  MantadWindowsLaunchRefusedError: 'unsupported_host',
  MantadWindowsCommandLineError: 'unsupported_host'
}

// Native preflight, PTY self-test and permanent Windows refusals repeat; transient races do not.
const UNAVAILABLE_BY_DEFERRAL_CODE: Record<string, MantadHostUnavailableReason> = {
  mantad_candidate_preflight_failed: 'native_preflight',
  mantad_activation_pty_self_test_failed: 'native_preflight',
  [MANTAD_WINDOWS_LAUNCH_REFUSED_CODE]: 'unsupported_host',
  [MANTAD_WINDOWS_COMMAND_LINE_UNSAFE_CODE]: 'unsupported_host'
}

// Reprobed on every connect, so fixing or upgrading the host needs no new Manta version.
const FIXABLE_ON_HOST: ReadonlySet<string> = new Set<MantadHostUnavailableReason>([
  'runtime_missing_library',
  'runtime_noexec',
  'windows_build_unsupported',
  'windows_no_extractor'
])

export function isMantadHostUnavailableFixableOnHost(reason: string): boolean {
  return FIXABLE_ON_HOST.has(reason)
}

export function mantadCandidateLaunchFailureCode(error: unknown): string {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return code === MANTAD_WINDOWS_LAUNCH_REFUSED_CODE ||
    code === MANTAD_WINDOWS_COMMAND_LINE_UNSAFE_CODE
    ? code
    : 'mantad_candidate_launch_failed'
}

export function classifyMantadHostUnavailable(failure: unknown): MantadHostUnavailableReason | null {
  if (failure instanceof Error) {
    return UNAVAILABLE_BY_ERROR_NAME[failure.name] ?? null
  }
  if (failure && typeof failure === 'object' && 'code' in failure) {
    const code = failure.code
    return typeof code === 'string' ? (UNAVAILABLE_BY_DEFERRAL_CODE[code] ?? null) : null
  }
  return null
}
