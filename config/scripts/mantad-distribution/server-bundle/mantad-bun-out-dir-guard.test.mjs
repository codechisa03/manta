import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assertSafeMantadBunOutDir } from './mantad-bun-out-dir-guard.mjs'

const dirs = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('assertSafeMantadBunOutDir', () => {
  it('allows subdirectories under repo out/, tmpdir, and RUNNER_TEMP', () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'mantad-out-guard-'))
    dirs.push(sandbox)
    const root = join(sandbox, 'repo')
    const tmp = join(sandbox, 'tmp')
    const runnerTemp = join(sandbox, 'runner-temp')
    mkdirSync(join(root, 'out'), { recursive: true })
    mkdirSync(tmp, { recursive: true })
    mkdirSync(runnerTemp, { recursive: true })

    expect(() =>
      assertSafeMantadBunOutDir(join(root, 'out', 'mantad-bun'), {
        root,
        tmpDir: tmp,
        homeDir: sandbox
      })
    ).not.toThrow()
    expect(() =>
      assertSafeMantadBunOutDir(join(tmp, 'mantad-bun-smoke'), {
        root,
        tmpDir: tmp,
        homeDir: sandbox
      })
    ).not.toThrow()
    expect(() =>
      assertSafeMantadBunOutDir(join(runnerTemp, 'bun-mantad'), {
        root,
        tmpDir: tmp,
        homeDir: sandbox,
        runnerTemp
      })
    ).not.toThrow()
  })

  it('refuses filesystem root, repo root, home dir, base out/ dir, and arbitrary paths', () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'mantad-out-guard-'))
    dirs.push(sandbox)
    const root = join(sandbox, 'repo')
    const tmp = join(sandbox, 'tmp')
    const home = join(sandbox, 'home')
    const unrelated = join(sandbox, 'unrelated')
    mkdirSync(join(root, 'out'), { recursive: true })
    mkdirSync(tmp, { recursive: true })
    mkdirSync(home, { recursive: true })
    mkdirSync(unrelated, { recursive: true })

    const opts = { root, tmpDir: tmp, homeDir: home }
    expect(() => assertSafeMantadBunOutDir('/', opts)).toThrow(/filesystem root/i)
    expect(() => assertSafeMantadBunOutDir(root, opts)).toThrow(/repository root/i)
    expect(() => assertSafeMantadBunOutDir(home, opts)).toThrow(/home directory/i)
    expect(() => assertSafeMantadBunOutDir(join(root, 'out'), opts)).toThrow(/base directory/i)
    expect(() => assertSafeMantadBunOutDir(tmp, opts)).toThrow(/base directory/i)
    expect(() => assertSafeMantadBunOutDir(unrelated, opts)).toThrow(
      /Refusing to recursively delete/i
    )
    expect(() => assertSafeMantadBunOutDir(join(root, 'out', '..', 'unrelated'), opts)).toThrow(
      /Refusing to recursively delete/i
    )
  })

  it('refuses an ancestor of the repo or home even inside an allowed root or with opt-in', () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'mantad-out-guard-'))
    dirs.push(sandbox)
    const work = join(sandbox, 'work')
    const root = join(work, 'repo')
    const home = join(work, 'home')
    mkdirSync(join(root, 'out'), { recursive: true })
    mkdirSync(home, { recursive: true })
    writeFileSync(join(work, '.build-hash'), 'abc123\n')

    // tmpDir is the sandbox, so `work` would otherwise pass as a tmp subdirectory.
    const opts = { root, tmpDir: sandbox, homeDir: home, allowUnsafe: true }
    expect(() => assertSafeMantadBunOutDir(work, opts)).toThrow(/contains/i)
    expect(() => assertSafeMantadBunOutDir(join(root, 'out', 'mantad-bun'), opts)).not.toThrow()
  })

  it('allows an existing directory outside out/ only with a build marker or explicit opt-in', () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'mantad-out-guard-'))
    dirs.push(sandbox)
    const root = join(sandbox, 'repo')
    const tmp = join(sandbox, 'tmp')
    const custom = join(sandbox, 'custom-dir')
    mkdirSync(join(root, 'out'), { recursive: true })
    mkdirSync(tmp, { recursive: true })
    mkdirSync(custom, { recursive: true })

    const opts = { root, tmpDir: tmp, homeDir: join(sandbox, 'home') }
    expect(() => assertSafeMantadBunOutDir(custom, opts)).toThrow(/Refusing to recursively delete/i)
    expect(() => assertSafeMantadBunOutDir(custom, { ...opts, allowUnsafe: true })).not.toThrow()

    writeFileSync(join(custom, '.build-hash'), 'abc123\n')
    expect(() => assertSafeMantadBunOutDir(custom, opts)).not.toThrow()
  })

  it('canonicalizes multi-level nonexistent --out-dir paths under symlinked roots', () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'mantad-out-guard-symlink-'))
    dirs.push(sandbox)
    const realTmp = join(sandbox, 'real-tmp')
    const linkTmp = join(sandbox, 'link-tmp')
    const realRoot = join(sandbox, 'real-repo')
    const linkRoot = join(sandbox, 'link-repo')
    mkdirSync(realTmp, { recursive: true })
    mkdirSync(realRoot, { recursive: true })
    symlinkSync(realTmp, linkTmp)
    symlinkSync(realRoot, linkRoot)

    // Neither `stage/` nor `stage/mantad-bun` exists yet under the symlinked tmp root.
    expect(() =>
      assertSafeMantadBunOutDir(join(linkTmp, 'stage', 'nested', 'mantad-bun'), {
        root: realRoot,
        tmpDir: realTmp,
        homeDir: join(sandbox, 'home')
      })
    ).not.toThrow()

    // `out/` does not exist yet in a fresh checkout under a symlinked repo path.
    expect(() =>
      assertSafeMantadBunOutDir(join(linkRoot, 'out', 'mantad-bun'), {
        root: realRoot,
        tmpDir: realTmp,
        homeDir: join(sandbox, 'home')
      })
    ).not.toThrow()
  })
})
