import type { Implementation } from '../generated/acp-protocol.generated'
import type { AcpSessionRuntimeOptions } from '../protocol/acp-session-runtime-options'
import type { AcpLaunchSpec } from './acp-launch-contract'

export const MANTA_ACP_CLIENT_INFO: Implementation = { name: 'manta', version: '1' }

/** The identity initialize sends to a spec's agent. */
export function acpClientInfo(
  spec: Pick<AcpLaunchSpec, 'clientInfo'>,
  fallback: Implementation = MANTA_ACP_CLIENT_INFO
): Implementation {
  return spec.clientInfo ?? fallback
}

/** Shared client identity and protocol error rules derived from an ACP launch spec. */
export function acpConnectionProtocolOptions(
  spec: Pick<AcpLaunchSpec, 'clientInfo' | 'dialect'>,
  fallback: Implementation = MANTA_ACP_CLIENT_INFO
): {
  clientInfo: Implementation
  nonAuthServerError?: AcpSessionRuntimeOptions['nonAuthServerError']
} {
  return {
    clientInfo: acpClientInfo(spec, fallback),
    nonAuthServerError: spec.dialect.nonAuthServerError
  }
}
