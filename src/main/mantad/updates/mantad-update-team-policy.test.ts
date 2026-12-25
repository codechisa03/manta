import { afterEach, describe, expect, it } from 'vitest'
import type { MantaCloudTeamPolicy } from '../../../shared/manta-profiles/manta-cloud-team-policy'
import { createDefaultLocalMantaProfile } from '../../../shared/manta-profiles/manta-profiles'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../../manta-profiles/cloud-auth/active-team-capabilities'
import { checkMantadPinnedVersion, type MantadUpdatePolicyFetch } from './mantad-update-team-policy'

const ROOT = '/manta-mantad-update-policy-test'
const NOW_MS = Date.parse('2026-12-11T12:00:00.000Z')
const DAY_MS = 24 * 60 * 60 * 1000

function seedTeamPolicy(teamPolicy: MantaCloudTeamPolicy | undefined): void {
  const cloud = {
    userId: 'user_1',
    cloudProfileId: 'cloud_1',
    email: 'member@example.test',
    linkedAt: 1,
    activeOrgId: 'org_1'
  }
  const profile = { ...createDefaultLocalMantaProfile(1), cloud }
  const finish = initializeActiveTeamProfile(ROOT, profile)
  finish({
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: NOW_MS + DAY_MS,
    identity: cloud,
    capabilities: {
      flags: { team_settings: true },
      ...(teamPolicy ? { teamPolicy } : {}),
      refreshedAt: NOW_MS
    }
  })
}

function releaseAgeFetch(publishedAt: string | null): MantadUpdatePolicyFetch {
  return async () =>
    publishedAt === null
      ? new Response('not found', { status: 404 })
      : new Response(JSON.stringify({ published_at: publishedAt, draft: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
}

afterEach(() => {
  const profile = createDefaultLocalMantaProfile(1)
  initializeActiveTeamProfile(ROOT, profile)(undefined)
  observeActiveTeamSession(ROOT, profile.id, undefined)
})

describe('checkMantadPinnedVersion', () => {
  it('blocks when disableUpdates is enabled', async () => {
    seedTeamPolicy({ orgIds: ['org_1'], disableUpdates: true })

    await expect(checkMantadPinnedVersion('1.4.300', 'v1.4.301')).resolves.toBe('blocked')
  })

  it('blocks an rc tag under the stable channel', async () => {
    seedTeamPolicy({ orgIds: ['org_1'], updateChannel: 'stable' })

    await expect(checkMantadPinnedVersion('1.4.300', 'v1.4.301-rc.1')).resolves.toBe('blocked')
  })

  it('delays a fresh tag inside the team delay window and allows it once past the delay', async () => {
    seedTeamPolicy({ orgIds: ['org_1'], updateChannel: 'stable', updateDelayDays: 7 })
    const twoDaysAgo = new Date(NOW_MS - 2 * DAY_MS).toISOString()
    const eightDaysAgo = new Date(NOW_MS - 8 * DAY_MS).toISOString()

    await expect(
      checkMantadPinnedVersion('1.4.300', 'v1.4.301', {
        fetch: releaseAgeFetch(twoDaysAgo),
        now: () => NOW_MS
      })
    ).resolves.toEqual({
      delayed: {
        version: '1.4.301',
        releasedAt: twoDaysAgo,
        availableAt: new Date(Date.parse(twoDaysAgo) + 7 * DAY_MS).toISOString(),
        delayDays: 7
      }
    })

    await expect(
      checkMantadPinnedVersion('1.4.300', 'v1.4.301', {
        fetch: releaseAgeFetch(eightDaysAgo),
        now: () => NOW_MS
      })
    ).resolves.toBe('allow')

    await expect(
      checkMantadPinnedVersion('1.4.300', 'v1.4.301', {
        fetch: releaseAgeFetch(null),
        now: () => NOW_MS
      })
    ).resolves.toBe('age-unknown')
  })
})
