import { readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MANTAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/mantad-managed-launch-env'
import {
  consumeMantadStartupQualification,
  isQualifiableMantadSlot,
  mantadStartupQualificationKey,
  mantadStartupQualificationUnchangedBy,
  recordMantadStartupQualification
} from './mantad-startup-qualification'
import { createQualifiableMantadSlot } from './testing/qualifiable-mantad-slot-fixture'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

/** Same length and same mtime: only the inode change time tells the files apart. */
async function rewriteInPlace(path: string): Promise<void> {
  const before = await stat(path)
  const text = await readFile(path, 'utf8')
  await writeFile(path, text.replace(/^\/\//, '/*').replace(/\n$/, '*'))
  await utimes(path, before.atime, before.mtime)
}

describe('startup qualification of a standalone slot', () => {
  it('admits only a slot directly under the serving profile, or a managed one', async () => {
    const { userDataPath, slotDir } = await createQualifiableMantadSlot()
    const profile = { MANTA_USER_DATA: userDataPath }

    expect(await isQualifiableMantadSlot(slotDir, profile, undefined)).toBe(true)
    expect(
      await isQualifiableMantadSlot(
        slotDir,
        { MANTA_USER_DATA: join(userDataPath, 'other') },
        undefined
      )
    ).toBe(false)
    expect(
      await isQualifiableMantadSlot(
        join(userDataPath, '.manta-remote', 'runtimes'),
        profile,
        undefined
      )
    ).toBe(false)
    expect(await isQualifiableMantadSlot('/opt/manta-server/mantad', profile, undefined)).toBe(false)

    // A data root configured through a link owns the same slots, whichever spelling the slot has.
    const alias = `${userDataPath}-alias`
    await symlink(userDataPath, alias)
    cleanups.push(() => rm(alias, { force: true }))
    const aliased = { MANTA_USER_DATA: alias }
    expect(await isQualifiableMantadSlot(slotDir, aliased, undefined)).toBe(true)
    expect(
      await isQualifiableMantadSlot(
        join(alias, '.manta-remote', basename(slotDir)),
        profile,
        undefined
      )
    ).toBe(true)
    expect(await isQualifiableMantadSlot('/opt/manta-server/mantad', aliased, undefined)).toBe(false)
    expect(
      await isQualifiableMantadSlot(
        '/opt/manta-server/mantad',
        { [MANTAD_MANAGED_ACTIVATION_ROOT_ENV]: '/x' },
        undefined
      )
    ).toBe(true)
  })

  it('does not vouch when a file changed while the full check ran', async () => {
    const { slotDir, version, artifacts } = await createQualifiableMantadSlot()

    const { key } = await mantadStartupQualificationUnchangedBy(slotDir, version, () =>
      rewriteInPlace(join(slotDir, artifacts[0]))
    )

    expect(key).toBeNull()
  })

  it.each(['artifact', 'runtime', 'environment'] as const)(
    'requires the full check again after the %s changes',
    async (changed) => {
      const { slotDir, version, artifacts, userDataPath } = await createQualifiableMantadSlot()
      const runtime = join(userDataPath, 'node')
      await writeFile(runtime, '// runtime 1\n')
      const env = { TMPDIR: '/tmp/one' }
      await recordMantadStartupQualification(
        slotDir,
        await mantadStartupQualificationKey(slotDir, version, env, runtime)
      )

      if (changed === 'artifact') {
        await rewriteInPlace(join(slotDir, artifacts.at(-1)!))
      } else if (changed === 'runtime') {
        await rewriteInPlace(runtime)
      }
      const atLaunch = await mantadStartupQualificationKey(
        slotDir,
        version,
        changed === 'environment' ? { TMPDIR: '/tmp/two' } : env,
        runtime
      )

      expect(await consumeMantadStartupQualification(slotDir, atLaunch)).toBe(false)
    }
  )
})
