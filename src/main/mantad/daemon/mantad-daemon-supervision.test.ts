import { afterEach, describe, expect, it, vi } from 'vitest'

const initDaemonPtyProvider = vi.hoisted(() => vi.fn())
vi.mock('../../daemon/providers/lifecycle/daemon-provider-init', () => ({ initDaemonPtyProvider }))

import { startMantadDaemon } from './mantad-daemon-supervision'
import { MantadTerminalsNotDurableError } from '../serve-startup/mantad-serve-supervision'
import { resolveMantadExitCode } from '../serve-startup/mantad-exit-code'
import {
  MANTA_SERVE_SUPERVISED_ENV,
  MANTAD_EXIT_TERMINALS_NOT_DURABLE
} from '../../../shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env[MANTA_SERVE_SUPERVISED_ENV]
})

describe('startMantadDaemon', () => {
  it('refuses to serve a supervised host whose terminals would die with it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    initDaemonPtyProvider.mockRejectedValue(new Error('daemon health check rejected'))

    process.env[MANTA_SERVE_SUPERVISED_ENV] = '1'
    const supervised = startMantadDaemon('linux')
    await expect(supervised).rejects.toBeInstanceOf(MantadTerminalsNotDurableError)
    const error = await supervised.catch((caught: unknown) => caught)
    expect(resolveMantadExitCode(error)).toBe(MANTAD_EXIT_TERMINALS_NOT_DURABLE)
    expect(String(error)).toContain('daemon health check rejected')
    expect(process.env[MANTA_SERVE_SUPERVISED_ENV]).toBeUndefined()

    await expect(startMantadDaemon('linux')).resolves.toMatchObject({
      state: 'unavailable'
    })
  })
})
