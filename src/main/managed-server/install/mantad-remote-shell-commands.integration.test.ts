// Execute generated commands in /bin/sh to catch quoting and shell-semantic errors.
import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  exportProfileStateJson,
  importProfileStateJson
} from '../../persistence/profile-state/documents/profile-state-documents'
import { openProfileStateDatabase } from '../../persistence/profile-state/database/profile-state-database'
import { mantadLivenessProbeCommand, parseMantadLiveness } from './mantad-remote-launch'
import { MANTAD_PID_FILENAME, MANTAD_READINESS_FILENAME } from './mantad-remote-host-support'
import { MANTAD_STOP_REQUEST_FILENAME } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'
import { parseMantadStopOutcome, stopMantadCommand } from './mantad-remote-process-control'
import {
  captureMantadStateSnapshotCommand,
  compareMantadStateSnapshotCommand,
  mantadSnapshotIsUnchanged,
  parseMantadSnapshotCapture,
  parseMantadSnapshotRestore,
  restoreMantadStateSnapshotCommand
} from '../host-state/mantad-state-snapshot'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { MANTAD_WINDOWS_HOST_SCRIPT } from '../host-state/mantad-windows-host-script'

const host = getRemoteHostPlatform('linux-x64')
let root = ''
let dataDir = ''
let snapshotDir = ''
const baseDir = (): string => join(root, '.manta-remote')
let versionDir = ''
const launchedPids = new Set<number>()
// Every case runs the Linux-host commands through /bin/sh, which Windows does not have.
const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

/** Stock Fedora WSL ships neither (#65477); both fail as a missing command would. */
const WITHOUT_AWK_OR_PS = 'awk() { return 127; }; ps() { return 127; };'

function sh(command: string): string {
  return execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mantad-shell-'))
  dataDir = join(root, '.manta')
  snapshotDir = join(root, 'snapshots', 'pre-0.2.0+bb01-1000')
  versionDir = join(root, '.manta-remote', 'mantad-0.2.0+bb01')
  mkdirSync(join(dataDir, 'profiles', 'p1'), { recursive: true })
  mkdirSync(join(dataDir, 'daemon'), { recursive: true })
  mkdirSync(versionDir, { recursive: true })
  writeFileSync(join(dataDir, 'manta-profile-index.json'), '{"v":"before"}')
  writeFileSync(join(dataDir, 'profiles', 'p1', 'manta-data.json'), '{"repos":"before"}')
  writeFileSync(join(dataDir, 'daemon', 'daemon.sock.token'), 'live-daemon-token')
})

afterEach(() => {
  for (const pid of launchedPids) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
  launchedPids.clear()
  rmSync(root, { recursive: true, force: true })
})

it.each(process.platform === 'win32' ? ['Windows'] : ['POSIX', 'Windows'])(
  '%s recovery ignores new backups while guarding live profile state',
  (platform) => {
    const windows = platform === 'Windows'
    const script = join(baseDir(), 'host-state.cjs')
    if (windows) {
      writeFileSync(script, MANTAD_WINDOWS_HOST_SCRIPT)
    }
    const run = (op: string): string =>
      execFileSync(process.execPath, [script, op, dataDir, snapshotDir], { encoding: 'utf8' })
    // Every POSIX answer must be the same on a distro without awk (#65477).
    const compare = (): boolean => {
      if (windows) {
        return mantadSnapshotIsUnchanged(run('snapshot-compare'))
      }
      const command = compareMantadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir())
      const [withAwk, withoutAwk] = ['', WITHOUT_AWK_OR_PS].map((shadow) =>
        mantadSnapshotIsUnchanged(sh(`${shadow} ${command}`))
      )
      expect(withoutAwk).toBe(withAwk)
      return withAwk === true
    }

    const profileDir = join(dataDir, 'profiles', 'p1')
    const primary = join(profileDir, 'profile-state.db')
    const previousBackup = join(
      profileDir,
      'profile-state.db.backup.1-12345678-abcd-4123-8123-123456789abc.db'
    )
    const newBackup = 'profile-state.db.backup.2-12345678-abcd-4123-8123-123456789abc.db'
    const nested = join(profileDir, 'nested')
    mkdirSync(nested)
    writeFileSync(primary, 'before')
    writeFileSync(previousBackup, 'old backup')
    const captured = windows
      ? run('snapshot-capture')
      : sh(captureMantadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
    expect(parseMantadSnapshotCapture(captured)).toBe('captured')

    writeFileSync(join(profileDir, newBackup), 'new backup')
    expect(compare()).toBe(true)
    rmSync(previousBackup)
    expect(compare()).toBe(false)
    writeFileSync(previousBackup, 'altered backup')
    expect(compare()).toBe(false)
    writeFileSync(previousBackup, 'old backup')
    const malformedBackup = join(profileDir, 'profile-state.db.backup.invalid.db')
    writeFileSync(malformedBackup, 'invalid backup')
    expect(compare()).toBe(false)
    rmSync(malformedBackup)
    rmSync(join(profileDir, newBackup))
    mkdirSync(join(profileDir, newBackup))
    expect(compare()).toBe(false)
    rmSync(join(profileDir, newBackup), { recursive: true })
    writeFileSync(primary, 'after')
    expect(compare()).toBe(false)
    writeFileSync(primary, 'before')
    writeFileSync(join(profileDir, 'manta-data.json'), 'changed legacy state')
    expect(compare()).toBe(false)
    writeFileSync(join(profileDir, 'manta-data.json'), '{"repos":"before"}')
    writeFileSync(join(nested, newBackup), 'real nested data')
    expect(compare()).toBe(false)
  }
)

describeOnPosix('state snapshot commands, run for real', () => {
  it('requires an intact comparison snapshot before an older build can restart', () => {
    expect(
      mantadSnapshotIsUnchanged(
        sh(compareMantadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
      )
    ).toBe(false)
    sh(captureMantadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
    writeFileSync(join(snapshotDir, 'state.tar'), 'not an archive')
    expect(
      mantadSnapshotIsUnchanged(
        sh(compareMantadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
      )
    ).toBe(false)
    expect(readFileSync(join(dataDir, 'profiles', 'p1', 'manta-data.json'), 'utf8')).toBe(
      '{"repos":"before"}'
    )
  })

  it('rejects symlinked profile state that a tar snapshot does not preserve', () => {
    const external = join(root, 'external-profile')
    mkdirSync(external)
    writeFileSync(join(external, 'manta-data.json'), '{"before":true}')
    const profile = join(dataDir, 'profiles', 'linked')
    symlinkSync(external, profile)

    expect(
      parseMantadSnapshotCapture(
        sh(captureMantadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
      )
    ).toBe('failed')

    mkdirSync(snapshotDir, { recursive: true })
    execFileSync('tar', ['-C', dataDir, '-cf', join(snapshotDir, 'state.tar'), 'profiles'])
    writeFileSync(join(external, 'manta-data.json'), '{"candidate":true}')
    expect(
      mantadSnapshotIsUnchanged(
        sh(compareMantadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
      )
    ).toBe(false)
    expect(readFileSync(join(external, 'manta-data.json'), 'utf8')).toBe('{"candidate":true}')
  })

  it('round-trips a quiescent SQLite profile database with its WAL sidecars', () => {
    const profileDirectory = join(dataDir, 'profiles', 'p1')
    const databasePath = join(profileDirectory, 'profile-state.db')
    const opened = openProfileStateDatabase(databasePath, 'p1')
    try {
      importProfileStateJson(
        opened.db,
        JSON.stringify({ settings: { theme: 'dark' }, snapshotMarker: 'before' })
      )
      // Keep the connection open so quiescent WAL/SHM files remain inside the archive boundary.
      expect(existsSync(`${databasePath}-wal`)).toBe(true)
      expect(
        parseMantadSnapshotCapture(
          sh(captureMantadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
        )
      ).toBe('captured')
    } finally {
      opened.db.close()
    }

    const changed = openProfileStateDatabase(databasePath, 'p1')
    try {
      importProfileStateJson(
        changed.db,
        JSON.stringify({ settings: { theme: 'light' }, snapshotMarker: 'after' })
      )
    } finally {
      changed.db.close()
    }
    expect(
      parseMantadSnapshotRestore(
        sh(restoreMantadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
      )
    ).toBe('restored')

    const restored = openProfileStateDatabase(databasePath, 'p1')
    try {
      expect(JSON.parse(exportProfileStateJson(restored.db))).toEqual({
        settings: { theme: 'dark' },
        snapshotMarker: 'before'
      })
    } finally {
      restored.db.close()
    }
  })

  it('leaves the live daemon runtime dir untouched through capture and restore', () => {
    sh(captureMantadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
    // Daemon tokens can change during rollback; restoring them would break terminal adoption.
    writeFileSync(join(dataDir, 'daemon', 'daemon.sock.token'), 'token-after-restart')
    sh(restoreMantadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
    expect(readFileSync(join(dataDir, 'daemon', 'daemon.sock.token'), 'utf8')).toBe(
      'token-after-restart'
    )
  })

  it('survives a data root whose path contains a quote and a space', () => {
    const nasty = join(root, `it's a dir`)
    mkdirSync(join(nasty, 'profiles'), { recursive: true })
    writeFileSync(join(nasty, 'manta-profile-index.json'), '{"v":"quoted"}')
    expect(
      parseMantadSnapshotCapture(
        sh(captureMantadStateSnapshotCommand(host, nasty, snapshotDir, baseDir()))
      )
    ).toBe('captured')
    expect(
      mantadSnapshotIsUnchanged(
        sh(compareMantadStateSnapshotCommand(host, nasty, snapshotDir, baseDir()))
      )
    ).toBe(true)
    writeFileSync(join(nasty, 'manta-profile-index.json'), '{"v":"changed"}')
    expect(
      mantadSnapshotIsUnchanged(
        sh(compareMantadStateSnapshotCommand(host, nasty, snapshotDir, baseDir()))
      )
    ).toBe(false)
    expect(
      parseMantadSnapshotRestore(
        sh(restoreMantadStateSnapshotCommand(host, nasty, snapshotDir, baseDir()))
      )
    ).toBe('restored')
    expect(readFileSync(join(nasty, 'manta-profile-index.json'), 'utf8')).toBe('{"v":"quoted"}')
  })
})

describeOnPosix('liveness and stop commands, run for real', () => {
  it('reports a reused PID running something other than this slot as DEAD', () => {
    const stranger = spawn('/bin/sh', ['-c', 'sleep 30'], { stdio: 'ignore' })
    try {
      writeFileSync(join(versionDir, MANTAD_PID_FILENAME), String(stranger.pid))
      expect(parseMantadLiveness(sh(mantadLivenessProbeCommand(host, versionDir)))).toBe('DEAD')
    } finally {
      stranger.kill('SIGKILL')
    }
  })

  // Slim Linux images ship no ps; after a reboot the recorded PID often names a new process (#34149).
  it.runIf(process.platform === 'linux')(
    'reads argv from /proc on a host without ps, so a reused PID is DEAD and the slot is LIVE',
    () => {
      const noPs = 'ps() { return 127; };'
      const stranger = spawn('/bin/sh', ['-c', 'sleep 30'], { stdio: 'ignore' })
      const slot = spawn(
        process.execPath,
        ['-e', 'setTimeout(() => {}, 30000)', join(versionDir, 'mantad.js')],
        { stdio: 'ignore' }
      )
      try {
        writeFileSync(join(versionDir, MANTAD_PID_FILENAME), String(stranger.pid))
        expect(
          parseMantadLiveness(sh(`${noPs} ${mantadLivenessProbeCommand(host, versionDir)}`))
        ).toBe('DEAD')
        writeFileSync(join(versionDir, MANTAD_PID_FILENAME), String(slot.pid))
        expect(
          parseMantadLiveness(sh(`${noPs} ${mantadLivenessProbeCommand(host, versionDir)}`))
        ).toBe('LIVE')
      } finally {
        stranger.kill('SIGKILL')
        slot.kill('SIGKILL')
      }
    }
  )

  // zsh and ksh print ESRCH lowercase; reading that as UNKNOWN left a dead server never restarted (#34149).
  describe('a recorded PID that no longer exists', () => {
    const exitedPid = (): string => sh('echo $$').trim()
    const killSays = (message: string): string => `kill() { echo "${message}" >&2; return 1; };`

    it.each([
      ['bash', 'bash: kill: (4242) - No such process'],
      ['zsh', 'zsh:kill:1: kill 4242 failed: no such process']
    ])('is DEAD when kill answers like %s', (_shell, message) => {
      writeFileSync(join(versionDir, MANTAD_PID_FILENAME), exitedPid())
      expect(
        parseMantadLiveness(
          sh(`${killSays(message)} ${mantadLivenessProbeCommand(host, versionDir)}`)
        )
      ).toBe('DEAD')
    })

    it('stays UNKNOWN when kill is denied rather than told the PID is gone', () => {
      writeFileSync(join(versionDir, MANTAD_PID_FILENAME), exitedPid())
      const denied = killSays('zsh:kill:1: kill 4242 failed: operation not permitted')
      expect(
        parseMantadLiveness(sh(`${denied} ${mantadLivenessProbeCommand(host, versionDir)}`))
      ).toBe('UNKNOWN')
    })
  })

  it.each(['mantad.js', 'mantad-server.js'])(
    'reports LIVE and stops a running %s even without entry files',
    async (entry) => {
      const child = spawn(
        process.execPath,
        ['-e', 'setTimeout(() => {}, 30000)', join(versionDir, entry)],
        { stdio: 'ignore' }
      )
      try {
        writeFileSync(join(versionDir, MANTAD_PID_FILENAME), String(child.pid))
        expect(parseMantadLiveness(sh(mantadLivenessProbeCommand(host, versionDir)))).toBe('LIVE')

        const exited = new Promise<NodeJS.Signals | null>((resolve) =>
          child.once('exit', (_code, signal) => resolve(signal))
        )
        expect(
          parseMantadStopOutcome(
            sh(stopMantadCommand(host, versionDir, { waitSeconds: 10, justLaunched: true }))
          )
        ).toBe('stopped')
        expect(await exited).toBe('SIGTERM')
        expect(parseMantadLiveness(sh(mantadLivenessProbeCommand(host, versionDir)))).toBe('DEAD')
      } finally {
        child.kill('SIGKILL')
      }
    }
  )

  it('refuses fallback SIGTERM when the recorded PID belongs to an unrelated process', async () => {
    const unrelated = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      stdio: 'ignore'
    })
    try {
      const readyLine = JSON.stringify({
        type: 'manta_server_ready',
        runtimeId: 'rt-recycled',
        boundEndpoint: 'ws://127.0.0.1:6768',
        health: { pid: unrelated.pid, stopRequests: 1 }
      })
      writeFileSync(join(versionDir, MANTAD_PID_FILENAME), String(unrelated.pid))
      writeFileSync(join(versionDir, MANTAD_READINESS_FILENAME), `${readyLine}\n`)
      expect(
        parseMantadStopOutcome(
          sh(stopMantadCommand(host, versionDir, { waitSeconds: 2, nodePath: process.execPath }))
        )
      ).toBe('still-running')
      // Unrelated process must still be alive, and the stop request is kept in case a slow mantad is polling it.
      expect(unrelated.exitCode).toBeNull()
      expect(() => process.kill(unrelated.pid!, 0)).not.toThrow()
      expect(existsSync(join(versionDir, MANTAD_STOP_REQUEST_FILENAME))).toBe(true)
    } finally {
      unrelated.kill('SIGKILL')
    }
  })

  it('never signals an unrelated process that reused the recorded PID', async () => {
    const unrelated = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      stdio: 'ignore'
    })
    try {
      writeFileSync(join(versionDir, MANTAD_PID_FILENAME), String(unrelated.pid))
      writeFileSync(
        join(versionDir, MANTAD_READINESS_FILENAME),
        JSON.stringify({ type: 'manta_server_ready', health: { pid: unrelated.pid } })
      )
      // A killed process would answer `stopped`.
      expect(
        parseMantadStopOutcome(
          sh(stopMantadCommand(host, versionDir, { waitSeconds: 2, nodePath: process.execPath }))
        )
      ).toBe('already-exited')
      expect(() => process.kill(unrelated.pid!, 0)).not.toThrow()
    } finally {
      unrelated.kill('SIGKILL')
    }
  })

  // kill -0 alone would keep exited zombies live, blocking stop completion and GC.
})
