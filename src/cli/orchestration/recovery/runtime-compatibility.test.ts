import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolvePackagedWindowsCompatibilityCommand } from './runtime-compatibility'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('resolvePackagedWindowsCompatibilityCommand', () => {
  it('accepts the packaged launcher path a shared tool process publishes', () => {
    vi.stubEnv('MANTA_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv(
      'MANTA_CLI_COMMAND',
      'C:\\Users\\alice\\AppData\\Local\\Programs\\manta\\resources\\bin\\manta.exe'
    )
    expect(resolvePackagedWindowsCompatibilityCommand()).toBe('manta')
  })

  it('still refuses anything that is not the Manta launcher', () => {
    vi.stubEnv('MANTA_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv('MANTA_CLI_COMMAND', 'C:\\Tools\\manta-dev.exe')
    expect(() => resolvePackagedWindowsCompatibilityCommand()).toThrow(
      'did not provide a valid resume command'
    )
  })
})
