import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  mkdirSync,
  renameSync
} from 'node:fs'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openProfileStateDatabase } from '../persistence/profile-state/database/profile-state-database'
import {
  createDefaultLocalMantaProfile,
  DEFAULT_LOCAL_MANTA_PROFILE_ID,
  MANTA_PROFILE_INDEX_SCHEMA_VERSION,
  type MantaProfileIndex
} from '../../shared/manta-profiles/manta-profiles'

const testState = { dir: '' }

// Profile resolution uses AppEnvironment; an Electron mock would leave the global fake directory.
installFakeAppEnvironment({ getPath: () => testState.dir })

async function loadProfileIndexStore() {
  vi.resetModules()
  return import('./profile-index-store')
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf-8'))
}

describe('profile index store', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'manta-profile-test-'))
    // Global test setup reinstalls its own fake before each test.
    installFakeAppEnvironment({ getPath: () => testState.dir })
  })

  afterEach(() => {
    removeTreeSync(testState.dir)
  })

  it('uses an existing active profile data file without overwriting it from legacy state', async () => {
    const profileId = 'work-profile'
    const profileDirectory = join(testState.dir, 'profiles', profileId)
    const profileData = { schemaVersion: 1, repos: [{ id: 'profile-repo' }] }
    mkdirSync(profileDirectory, { recursive: true })
    writeFileSync(join(profileDirectory, 'manta-data.json'), JSON.stringify(profileData), 'utf-8')
    writeFileSync(
      join(testState.dir, 'manta-data.json'),
      JSON.stringify({ schemaVersion: 1, repos: [{ id: 'legacy-repo' }] }),
      'utf-8'
    )
    const index: MantaProfileIndex = {
      schemaVersion: MANTA_PROFILE_INDEX_SCHEMA_VERSION,
      activeProfileId: profileId,
      profiles: [
        {
          id: profileId,
          name: 'Work',
          avatar: { kind: 'initials', initials: 'W', color: 'neutral' },
          kind: 'local',
          createdAt: 1,
          updatedAt: 1,
          lastOpenedAt: 1
        }
      ]
    }
    writeFileSync(join(testState.dir, 'manta-profile-index.json'), JSON.stringify(index), 'utf-8')

    const { ensureActiveMantaProfile } = await loadProfileIndexStore()
    const activeProfile = ensureActiveMantaProfile()

    expect(activeProfile.profile.id).toBe(profileId)
    expect(activeProfile.dataFile).toBe(join(profileDirectory, 'manta-data.json'))
    expect(activeProfile.stateDatabaseFile).toBe(join(profileDirectory, 'profile-state.db'))
    expect(readJson(activeProfile.dataFile)).toEqual(profileData)
  })

  it('does not copy legacy JSON into a database-only default profile', async () => {
    writeFileSync(
      join(testState.dir, 'manta-data.json'),
      JSON.stringify({ settings: { theme: 'legacy' } }),
      'utf-8'
    )
    const profileDirectory = join(testState.dir, 'profiles', DEFAULT_LOCAL_MANTA_PROFILE_ID)
    mkdirSync(profileDirectory, { recursive: true })
    const database = openProfileStateDatabase(
      join(profileDirectory, 'profile-state.db'),
      DEFAULT_LOCAL_MANTA_PROFILE_ID
    )
    database.db.close()

    const { ensureActiveMantaProfile } = await loadProfileIndexStore()
    const activeProfile = ensureActiveMantaProfile()

    expect(activeProfile.stateDatabaseFile).toBe(join(profileDirectory, 'profile-state.db'))
    expect(existsSync(activeProfile.dataFile)).toBe(false)
    expect(readFileSync(join(testState.dir, 'manta-data.json'), 'utf-8')).toContain('legacy')
  })

  it.each([
    'manta-data.json.sqlite-export.1.json',
    'profile-state.db.backup.1789999999999-00000000-0000-4000-8000-000000000000.db',
    'profile-state.db-wal',
    'profile-state.db-shm',
    'profile-state.db-journal',
    'profile-state.db.authority'
  ])('does not seed a stale mirror when %s exists without the database', async (artifact) => {
    writeFileSync(
      join(testState.dir, 'manta-data.json'),
      JSON.stringify({ settings: { theme: 'legacy' } }),
      'utf-8'
    )
    const profileDirectory = join(testState.dir, 'profiles', DEFAULT_LOCAL_MANTA_PROFILE_ID)
    mkdirSync(profileDirectory, { recursive: true })
    writeFileSync(
      join(profileDirectory, artifact),
      JSON.stringify({ settings: { theme: 'migrated' } }),
      'utf-8'
    )

    const { ensureActiveMantaProfile } = await loadProfileIndexStore()
    const activeProfile = ensureActiveMantaProfile()

    expect(existsSync(activeProfile.dataFile)).toBe(false)
    expect(readFileSync(join(testState.dir, 'manta-data.json'), 'utf-8')).toContain('legacy')
  })

  it('publishes a profile only after initialization without losing concurrent creations', async () => {
    const store = await loadProfileIndexStore()
    const first = await store.createLocalMantaProfile(
      { name: 'First' },
      testState.dir,
      async (id) => {
        const second = await store.createLocalMantaProfile({ name: 'Second' }, testState.dir)
        expect(second.profiles.some((profile) => profile.id === id)).toBe(false)
      }
    )
    expect(first.profiles.slice(-2).map((profile) => profile.name)).toEqual(['Second', 'First'])
  })

  it('supersedes a sign-in still in flight before the switch is published', async () => {
    const { createLocalMantaProfile, setActiveMantaProfile } = await loadProfileIndexStore()
    const attempts = await import('./cloud-auth/profile-cloud-connect-attempts')
    const created = await createLocalMantaProfile({ name: 'Work' })
    const attempt = attempts.beginCloudConnectAttempt()

    setActiveMantaProfile(created.profile.id)

    expect(attempts.isCloudConnectAttemptSuperseded(attempt)).toBe(true)
  })

  const posixIt = process.platform === 'win32' ? it.skip : it
  posixIt('writes a fresh profile index when umask removes owner-write permission', async () => {
    const store = await loadProfileIndexStore()
    const indexPath = (await import('./profile-storage-paths')).getMantaProfileIndexPath()
    const profile = createDefaultLocalMantaProfile(1)
    const index: MantaProfileIndex = {
      schemaVersion: MANTA_PROFILE_INDEX_SCHEMA_VERSION,
      activeProfileId: profile.id,
      profiles: [profile]
    }
    const originalUmask = process.umask(0o200)

    try {
      expect(() => store.writeProfileIndex(indexPath, index)).not.toThrow()
    } finally {
      process.umask(originalUmask)
    }

    expect(readJson(indexPath)).toEqual(index)
  })

  it('retains the selected profile when only its backup index remains', async () => {
    const store = await loadProfileIndexStore()
    store.ensureActiveMantaProfile()
    const created = await store.createLocalMantaProfile({ name: 'Work' })
    store.setActiveMantaProfile(created.profile.id)
    const indexPath = (await import('./profile-storage-paths')).getMantaProfileIndexPath()
    renameSync(indexPath, `${indexPath}.bak`)

    expect(store.loadOrCreateProfileIndex(testState.dir).activeProfileId).toBe(created.profile.id)
    expect(store.ensureActiveMantaProfile().profile.id).toBe(created.profile.id)
    expect(readJson(indexPath)).toMatchObject({ activeProfileId: created.profile.id })
  })

  it('rejects profile ids that are not safe path segments', async () => {
    const store = await loadProfileIndexStore()
    const indexPath = (await import('./profile-storage-paths')).getMantaProfileIndexPath()
    const index: MantaProfileIndex = {
      schemaVersion: MANTA_PROFILE_INDEX_SCHEMA_VERSION,
      activeProfileId: '../../escape',
      profiles: [
        {
          id: '../../escape',
          name: 'Evil',
          avatar: { kind: 'initials', initials: 'E', color: 'neutral' },
          kind: 'local',
          createdAt: 1,
          updatedAt: 1,
          lastOpenedAt: 1
        }
      ]
    }
    mkdirSync(testState.dir, { recursive: true })
    writeFileSync(indexPath, JSON.stringify(index), 'utf-8')

    expect(() => store.ensureActiveMantaProfile()).toThrow('Could not read active profile index')
    expect(readJson(indexPath)).toEqual(index)
  })

  it('replaces a hard-linked backup without mutating the unrelated inode', async () => {
    const store = await loadProfileIndexStore()
    const indexPath = (await import('./profile-storage-paths')).getMantaProfileIndexPath()
    const first = createDefaultLocalMantaProfile(1)
    const firstIndex: MantaProfileIndex = {
      schemaVersion: MANTA_PROFILE_INDEX_SCHEMA_VERSION,
      activeProfileId: first.id,
      profiles: [first]
    }
    store.writeProfileIndex(indexPath, firstIndex)

    const unrelated = join(testState.dir, 'unrelated.json')
    writeFileSync(unrelated, '{"preserve":true}', 'utf-8')
    linkSync(unrelated, `${indexPath}.bak`)

    const second = { ...first, name: 'Updated' }
    const secondIndex: MantaProfileIndex = { ...firstIndex, profiles: [second] }
    store.writeProfileIndex(indexPath, secondIndex)

    expect(readFileSync(unrelated, 'utf-8')).toBe('{"preserve":true}')
    expect(readJson(`${indexPath}.bak`)).toEqual(firstIndex)
    expect(readJson(indexPath)).toEqual(secondIndex)
  })

  it('serves reads from memory and writes through when owned, while unowned callers still read disk', async () => {
    const store = await loadProfileIndexStore()
    const indexPath = (await import('./profile-storage-paths')).getMantaProfileIndexPath()

    // Owned process starting with a missing index creates it once and caches it.
    const { acquireDesktopProfileInstanceLock } =
      await import('../startup/profile-startup/desktop-profile-instance-lock')
    const admission = acquireDesktopProfileInstanceLock(testState.dir)
    expect(admission.state).toBe('acquired')
    if (admission.state === 'acquired') {
      onTestFinished(() => admission.lock.release())
    }
    const initial = store.ensureActiveMantaProfile(testState.dir)
    expect(initial.profile.id).toBe(DEFAULT_LOCAL_MANTA_PROFILE_ID)
    expect(existsSync(indexPath)).toBe(true)

    // Deleting the file underneath does not break owned reads or recreate the file.
    unlinkSync(indexPath)
    expect(store.readProfileIndex(indexPath)?.activeProfileId).toBe(DEFAULT_LOCAL_MANTA_PROFILE_ID)
    expect(store.getMantaProfileListState(testState.dir).activeProfileId).toBe(
      DEFAULT_LOCAL_MANTA_PROFILE_ID
    )
    expect(existsSync(indexPath)).toBe(false)

    // Owner writes update memory immediately after atomic rename.
    const created = await store.createLocalMantaProfile({ name: 'Work' }, testState.dir)
    unlinkSync(indexPath)
    expect(store.getMantaProfileListState(testState.dir).profiles.map((p) => p.id)).toContain(
      created.profile.id
    )

    // Switching active profile updates memory and ensures the new profile directory once.
    store.setActiveMantaProfile(created.profile.id, testState.dir)
    unlinkSync(indexPath)
    const switched = store.ensureActiveMantaProfile(testState.dir)
    expect(switched.profile.id).toBe(created.profile.id)
    expect(existsSync(switched.profileDirectory)).toBe(true)

    // A fresh unowned module instance still reads external disk changes directly.
    const unownedStore = await loadProfileIndexStore()
    const externalProfile = createDefaultLocalMantaProfile(2)
    const externalIndex: MantaProfileIndex = {
      schemaVersion: MANTA_PROFILE_INDEX_SCHEMA_VERSION,
      activeProfileId: externalProfile.id,
      profiles: [{ ...externalProfile, name: 'External' }]
    }
    writeFileSync(indexPath, JSON.stringify(externalIndex), 'utf-8')
    expect(unownedStore.getMantaProfileListState(testState.dir).profiles[0]?.name).toBe('External')

    const updatedExternal: MantaProfileIndex = {
      ...externalIndex,
      profiles: [{ ...externalProfile, name: 'External Updated' }]
    }
    writeFileSync(indexPath, JSON.stringify(updatedExternal), 'utf-8')
    expect(unownedStore.getMantaProfileListState(testState.dir).profiles[0]?.name).toBe(
      'External Updated'
    )
  })

  it('preserves backup when an owned process recovers from .bak after a corrupt primary', async () => {
    const store = await loadProfileIndexStore()
    const indexPath = (await import('./profile-storage-paths')).getMantaProfileIndexPath()
    const profile = createDefaultLocalMantaProfile(1)
    const validIndex: MantaProfileIndex = {
      schemaVersion: MANTA_PROFILE_INDEX_SCHEMA_VERSION,
      activeProfileId: profile.id,
      profiles: [profile]
    }
    mkdirSync(testState.dir, { recursive: true })
    writeFileSync(indexPath, '{corrupt', 'utf-8')
    writeFileSync(`${indexPath}.bak`, JSON.stringify(validIndex), 'utf-8')

    store.ownProfileIndexInThisProcess(testState.dir)
    expect(store.readProfileIndex(indexPath)).toEqual(validIndex)

    // Writing a new profile must not back up the corrupt primary over .bak.
    const created = await store.createLocalMantaProfile({ name: 'Recovered' }, testState.dir)
    expect(readJson(`${indexPath}.bak`)).toEqual(validIndex)
    expect(readJson(indexPath)).toMatchObject({
      profiles: expect.arrayContaining([expect.objectContaining({ id: created.profile.id })])
    })

    // Once a valid primary has been written, the next write rolls it into .bak.
    store.setActiveMantaProfile(created.profile.id, testState.dir)
    const validBackupAfterSwitch = readJson(`${indexPath}.bak`)
    expect(validBackupAfterSwitch).toMatchObject({
      activeProfileId: profile.id,
      profiles: expect.arrayContaining([expect.objectContaining({ id: created.profile.id })])
    })

    // If the primary becomes corrupt mid-session, a later write must not copy corrupt bytes into .bak.
    writeFileSync(indexPath, '{corrupt-mid-session', 'utf-8')
    await store.createLocalMantaProfile({ name: 'After Corruption' }, testState.dir)
    expect(readJson(`${indexPath}.bak`)).toEqual(validBackupAfterSwitch)
  })
})
