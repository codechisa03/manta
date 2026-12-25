import { describe, expect, it } from 'vitest'
import { getInheritedAgentSessionStampEnvKeysToDelete } from './pi-agent'

const EXPECTED_HOST_CREDENTIAL_KEYS = [
  'MANTA_AZURE_DEVOPS_TOKEN',
  'MANTA_AZURE_DEVOPS_PAT',
  'MANTA_AZURE_DEVOPS_ACCESS_TOKEN',
  'MANTA_GITEA_TOKEN',
  'MANTA_BITBUCKET_ACCESS_TOKEN',
  'MANTA_BITBUCKET_API_TOKEN'
] as const

describe('getInheritedAgentSessionStampEnvKeysToDelete', () => {
  it('includes all Manta host credential keys unless overridden in spawnEnv', () => {
    const defaultDeletions = getInheritedAgentSessionStampEnvKeysToDelete(undefined)
    for (const key of EXPECTED_HOST_CREDENTIAL_KEYS) {
      expect(defaultDeletions).toContain(key)
    }

    const withOverride = getInheritedAgentSessionStampEnvKeysToDelete({
      MANTA_AZURE_DEVOPS_TOKEN: 'explicit-value'
    })
    expect(withOverride).not.toContain('MANTA_AZURE_DEVOPS_TOKEN')
    expect(withOverride).toContain('MANTA_AZURE_DEVOPS_PAT')
    expect(withOverride).toContain('MANTA_GITEA_TOKEN')
  })
})
