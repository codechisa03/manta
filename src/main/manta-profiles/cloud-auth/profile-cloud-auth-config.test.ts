import { afterEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  allowsPlaintextMantaCloudSession,
  getMantaCloudAuthConfig,
  getMantaPushGatewayUrl,
  isMantaCloudDevAuthEnabled
} from './profile-cloud-auth-config'

const DEV_OVERRIDES = {
  MANTA_CLOUD_API_URL: 'http://127.0.0.1:8787',
  MANTA_CLOUD_CLIENT_ID: 'local-client',
  MANTA_CLOUD_DEV_AUTH: '1',
  MANTA_CLOUD_ALLOW_PLAINTEXT_SESSION: '1'
}

describe('Manta cloud auth config read from the installed app environment', () => {
  afterEach(() => installFakeAppEnvironment())

  it('refuses dev auth, plaintext sessions and HTTP endpoints in a packaged host', () => {
    installFakeAppEnvironment({ isPackaged: () => true })

    expect(isMantaCloudDevAuthEnabled(DEV_OVERRIDES)).toBe(false)
    expect(allowsPlaintextMantaCloudSession(DEV_OVERRIDES)).toBe(false)
    expect(getMantaCloudAuthConfig(DEV_OVERRIDES)).toEqual({
      configured: false,
      setupMessage: 'Manta Cloud sign-in is not configured for this build.'
    })
    expect(getMantaPushGatewayUrl({ MANTA_PUSH_GATEWAY_URL: 'http://127.0.0.1:9000' })).toBe(
      'https://push.onmanta.dev'
    )
    expect(getMantaCloudAuthConfig({})).toMatchObject({
      configured: true,
      config: { apiBaseUrl: 'https://login.onmanta.dev', clientId: 'manta-desktop' }
    })
  })

  it('ignores MANTA_CLOUD_* env overrides in a packaged managed host', () => {
    installFakeAppEnvironment({ isPackaged: () => true })

    expect(
      getMantaCloudAuthConfig(
        {
          MANTA_CLOUD_API_URL: 'https://spoofed.example.com',
          MANTA_CLOUD_CLIENT_ID: 'spoofed-client'
        },
        true,
        true
      )
    ).toMatchObject({
      configured: true,
      config: {
        apiBaseUrl: 'https://login.onmanta.dev',
        authorizeEndpoint: 'https://login.onmanta.dev/v1/desktop/auth/authorize',
        clientId: 'manta-desktop'
      }
    })
  })
})
