import type {
  MantaCloudCapabilities,
  MantaCloudOrgSummary,
  MantaProfileCloudSummary
} from '../../../shared/manta-profiles/manta-profiles'

export type MantaCloudSessionExchangeResponse = {
  accessToken: string
  refreshToken: string
  expiresAt: number
  cloud: MantaProfileCloudSummary
  organizations?: MantaCloudOrgSummary[]
  capabilities: MantaCloudCapabilities
  /** From a refresh that sent this install's machine id, on an auth service that issues it. */
  wakeToken?: MantaCloudWakeToken
}

/** Opens the invite wake socket only; refused as any other token. */
export type MantaCloudWakeToken = { token: string; expiresAt: number }
