import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { readWslAccountFacts, wslAccountFactsCommand } from './wsl-mantad-account-facts'

// A managed mantad's argv as `ps -eo uid=,args=` prints it; it listens on 6800 or the next free port.
const ROOT_MANTAD =
  '    0 /root/.manta-remote/1.4.274/node /root/.manta-remote/1.4.274/mantad.js --json --bind 127.0.0.1 --port 6768'

function run(command: string): ReturnType<typeof readWslAccountFacts> {
  const [userLine = '', keyLine = '', peerLine = ''] = execFileSync('sh', ['-c', command], {
    encoding: 'utf8'
  }).split('\n')
  return readWslAccountFacts(userLine, keyLine, peerLine)
}

describe.skipIf(process.platform === 'win32')('WSL account facts probe', () => {
  const dirs: string[] = []
  afterEach(async () => await removeTempDirs(dirs.splice(0)))

  it("names another account's managed mantad", () => {
    const dir = mkdtempSync(join(tmpdir(), 'manta-wsl-facts-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'ps'), `${ROOT_MANTAD}\n`)
    const facts = run(wslAccountFactsCommand({ processes: `cat '${join(dir, 'ps')}'` }))
    expect(facts?.otherServerAccount?.uid).toBe('0')
  })

  // A server started with `su nobody -c "node …"` sits under its root su parent, whose argv carries the
  // same entry: the notice names the account the server runs as, not the parent's.
  it("names the server's own account, not its su parent's", () => {
    const dir = mkdtempSync(join(tmpdir(), 'manta-wsl-facts-'))
    dirs.push(dir)
    const mantad = '/srv/.manta-remote/1.4.274/mantad.js --json --bind 127.0.0.1 --port 6768'
    const lines = [
      `    0 su nobody -s /bin/sh -c /srv/.manta-remote/1.4.274/node ${mantad}`,
      `    0 /usr/bin/su nobody -s /bin/sh -c /srv/.manta-remote/1.4.274/node ${mantad}`,
      `    0 sh -c /srv/.manta-remote/1.4.274/node ${mantad}`,
      `65534 /srv/.manta-remote/1.4.274/node --max-old-space-size=4096 ${mantad}`
    ]
    writeFileSync(join(dir, 'ps'), `${lines.join('\n')}\n`)
    const facts = run(wslAccountFactsCommand({ processes: `cat '${join(dir, 'ps')}'` }))
    expect(facts?.otherServerAccount?.uid).toBe('65534')
  })

  // A runtime under a home whose path has a space still names its owner; the wrapper still doesn't.
  it.each([
    ['sh', 'sh'],
    ['dash', process.platform === 'darwin' ? '/bin/dash' : 'dash']
  ])('names a server whose runtime path has a space (%s)', (_label, shell) => {
    const dir = mkdtempSync(join(tmpdir(), 'manta-wsl-facts-'))
    dirs.push(dir)
    const home = '/home/dev box/.manta-remote'
    const mantad = `${home}/1.4.274/mantad.js --json --bind 127.0.0.1 --port 6768`
    const lines = [
      `    0 su nobody -s /bin/sh -c ${home}/bun-runtime ${mantad}`,
      `65534 ${home}/bun-runtime ${mantad}`
    ]
    writeFileSync(join(dir, 'ps'), `${lines.join('\n')}\n`)
    const command = wslAccountFactsCommand({ processes: `cat '${join(dir, 'ps')}'` })
    const [userLine = '', keyLine = '', peerLine = ''] = execFileSync(shell, ['-c', command], {
      encoding: 'utf8'
    }).split('\n')
    expect(readWslAccountFacts(userLine, keyLine, peerLine)?.otherServerAccount?.uid).toBe('65534')
  })

  // The guard's own example: an executable runtime under a path with ' -- ' in it still counts,
  // while a wrapper's ' -' arguments (su, sh -c) still don't.
  it("names a server whose executable runtime path has ' -- ' in it", () => {
    const dir = mkdtempSync(join(tmpdir(), 'manta-wsl-facts-'))
    dirs.push(dir)
    const home = join(dir, 'dev -- work')
    mkdirSync(home)
    writeFileSync(join(home, 'node'), '#!/bin/sh\n', { mode: 0o755 })
    const mantad = `${home}/1.4.274/mantad.js --json --bind 127.0.0.1 --port 6768`
    const lines = [
      `    0 /usr/bin/su nobody -s /bin/sh -c ${home}/node ${mantad}`,
      `65534 ${home}/node --max-old-space-size=4096 ${mantad}`
    ]
    writeFileSync(join(dir, 'ps'), `${lines.join('\n')}\n`)
    const facts = run(wslAccountFactsCommand({ processes: `cat '${join(dir, 'ps')}'` }))
    expect(facts?.otherServerAccount?.uid).toBe('65534')
  })
})

describe('WSL account facts parsing', () => {
  it("refuses output that isn't the probe's, and reads a missing key as none", () => {
    expect(
      readWslAccountFacts('Welcome to Ubuntu', '__MANTA_WSL_KEY__ ', '__MANTA_WSL_PEER__  ')
    ).toBeNull()
    expect(
      readWslAccountFacts(
        '__MANTA_WSL_USER__ 1001 qauser',
        '__MANTA_WSL_KEY__ ',
        '__MANTA_WSL_PEER__  '
      )
    ).toEqual({ account: { uid: '1001', name: 'qauser' }, ownKey: null })
  })
})
