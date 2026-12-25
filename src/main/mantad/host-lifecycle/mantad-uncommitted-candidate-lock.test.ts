import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const TXN = '5f0c1f0e-7a52-4d0e-9a0b-2f6a3c1d9e11'
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

/** Starts and cleanly stops a server host the way `manta serve` does, under the given supervisor environment. */
async function runAndStop(variables: Record<string, string>, at?: string): Promise<string> {
  vi.resetModules()
  const channel = await import('./mantad-supervisor-channel')
  const { startMantadWithHost } = await import('./mantad-lifecycle')
  const env: NodeJS.ProcessEnv = { ...variables }
  channel.takeMantadSupervisorChannel(
    Object.assign(new EventEmitter(), { env, connected: true, send: () => true })
  )
  const root = at ?? mkdtempSync(join(tmpdir(), 'manta-candidate-lock-'))
  roots.push(root)
  const host = await startMantadWithHost(
    root,
    async () => ({}),
    () => {}
  )
  await host.stop()
  return join(root, 'mantad.lock')
}

describe('a server started while the supervisor reserves the profile', () => {
  const CANDIDATE = { MANTA_SERVE_SUPERVISOR_IPC: '1', MANTA_SERVE_CANDIDATE_TXN: TXN }

  it('waits for the reservation to end when it is the candidate, and is refused otherwise', async () => {
    const root = mkdtempSync(join(tmpdir(), 'manta-candidate-admission-'))
    roots.push(root)
    const { acquireProfileStateMaintenance } =
      await import('../../persistence/profile-state/access/profile-state-access')
    const reservation = acquireProfileStateMaintenance(root)
    try {
      await expect(runAndStop({}, root)).rejects.toThrow()
      const candidate = runAndStop(CANDIDATE, root)
      // Holding the instance lock is what the supervisor waits for before it ends the reservation.
      await vi.waitFor(() =>
        expect(JSON.parse(readFileSync(join(root, 'mantad.lock'), 'utf8'))).toMatchObject({
          pid: process.pid
        })
      )
      reservation.release()
      await expect(candidate).resolves.toBe(join(root, 'mantad.lock'))
    } finally {
      reservation.release()
    }
  })
})
