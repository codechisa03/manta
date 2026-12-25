import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  mantadSupervisorMessage,
  type MantadCandidateBound
} from '../../../shared/remote-runtime/serve-supervisor/mantad-supervised-update-handoff'

const TXN = '5f0c1f0e-7a52-4d0e-9a0b-2f6a3c1d9e11'

function supervisedHost(variables: Record<string, string>, connected = true) {
  const sent: unknown[] = []
  const env: NodeJS.ProcessEnv = { ...variables }
  const host = Object.assign(new EventEmitter(), {
    env,
    connected,
    send: (message: unknown) => sent.push(message) > 0
  })
  return { host, sent }
}

async function loadChannel() {
  vi.resetModules()
  return import('./mantad-supervisor-channel')
}

const bound: MantadCandidateBound = {
  pid: 1,
  runtimeId: 'candidate-runtime',
  boundEndpoint: 'ws://127.0.0.1:1',
  health: {
    buildHash: 'feedfacefeedface',
    buildVersion: '0.1.0+bbbbbbbbbbbb',
    nodeVersion: '24.0.0',
    nodeAbi: '137',
    platform: 'linux',
    arch: 'x64',
    pid: 1,
    terminalDaemon: {
      state: 'live',
      ownsFreshSessions: true,
      pid: 2,
      buildVersion: null,
      entryPath: null,
      protocolVersion: null,
      cgroupUnit: null,
      selfTest: { ok: true, coverage: 'pty-spawn', verdict: 'healthy', durationMs: 1 }
    }
  }
}
const { health, ...endpoint } = bound
type Channel = Awaited<ReturnType<typeof loadChannel>>
/** Commits as startup does, counting how often the launcher hash and daemon probe would run. */
function commit(channel: Channel) {
  const collect = vi.fn(async () => health)
  return { collect, readiness: channel.commitMantadCandidateWithHealth(collect, () => endpoint) }
}
/** A turn of the event loop settles every already-resolvable promise without waiting on the clock. */
async function settled(promise: Promise<unknown>): Promise<string> {
  let state = 'pending'
  promise.then(
    () => (state = 'resolved'),
    () => (state = 'rejected')
  )
  await new Promise((resolve) => setImmediate(resolve))
  return state
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('supervised server channel', () => {
  it('holds a candidate before the profile and before serving until its own cutover says so', async () => {
    const channel = await loadChannel()
    const { host, sent } = supervisedHost({
      MANTA_SERVE_SUPERVISOR_IPC: '1',
      MANTA_SERVE_CANDIDATE_TXN: TXN
    })
    const taken = channel.takeMantadSupervisorChannel(host)
    // Cleared so nothing this server launches inherits the supervisor.
    expect(host.env).toEqual({})
    const armed = taken.armed()
    host.emit('message', mantadSupervisorMessage('another-cutover', { kind: 'arm' }))
    expect(await settled(armed)).toBe('pending')
    host.emit('message', mantadSupervisorMessage(TXN, { kind: 'arm' }))
    expect(await settled(armed)).toBe('resolved')

    const second = await loadChannel()
    const next = supervisedHost({ MANTA_SERVE_SUPERVISOR_IPC: '1', MANTA_SERVE_CANDIDATE_TXN: TXN })
    second.takeMantadSupervisorChannel(next.host)
    const { collect, readiness: committed } = commit(second)
    expect(await settled(committed)).toBe('pending')
    expect(second.mantadCandidateUncommitted()).toBe(true)
    expect(next.sent).toEqual([mantadSupervisorMessage(TXN, { kind: 'bound', bound })])
    next.host.emit('message', mantadSupervisorMessage('another-cutover', { kind: 'commit' }))
    expect(await settled(committed)).toBe('pending')
    next.host.emit('message', mantadSupervisorMessage(TXN, { kind: 'commit' }))
    expect(await settled(committed)).toBe('resolved')
    expect(second.mantadCandidateUncommitted()).toBe(false)
    // Readiness reuses the verdict the supervisor judged instead of probing the daemon again.
    expect(await (await committed)()).toBe(health)
    expect(collect).toHaveBeenCalledTimes(1)
    expect(sent).toEqual([])
  })

  it('ends an undecided candidate when the supervisor is lost or a stop arrives', async () => {
    for (const lose of ['disconnect', 'stop', 'gone-before-start'] as const) {
      const channel = await loadChannel()
      const { host } = supervisedHost(
        { MANTA_SERVE_SUPERVISOR_IPC: '1', MANTA_SERVE_CANDIDATE_TXN: TXN },
        lose !== 'gone-before-start'
      )
      const taken = channel.takeMantadSupervisorChannel(host)
      if (lose === 'gone-before-start') {
        await expect(taken.armed()).rejects.toBeInstanceOf(channel.MantadSupervisorLostError)
        continue
      }
      const { readiness: committed } = commit(channel)
      if (lose === 'disconnect') {
        host.emit('disconnect')
      } else {
        channel.abortMantadCandidateCommit('stop requested')
      }
      await expect(committed).rejects.toBeInstanceOf(channel.MantadSupervisorLostError)
      expect(channel.mantadCandidateUncommitted()).toBe(true)
    }
  })
})
