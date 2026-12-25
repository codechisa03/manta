import { describe, expect, it } from 'vitest'
import { prepareMcpCommandLaunch } from './mcp-command-launch'

describe('prepareMcpCommandLaunch MANTA_USER_DATA_PATH boundary', () => {
  it('preserves MANTA_USER_DATA_PATH only for opted-in structured-session launches', () => {
    const server = { command: process.execPath, args: ['server.js'], env: {} }
    const sealedBase = {
      MANTA_STRUCTURED_SESSION: '1',
      MANTA_AGENT_SESSION_ID: 'chat-1',
      MANTA_USER_DATA_PATH: '/custom/manta-profile',
      ELECTRON_RUN_AS_NODE: '1',
      MANTA_MCP_STDIO_TARGET: '{"command":"node"}'
    }

    const bridged = prepareMcpCommandLaunch(server, process.cwd(), {
      platform: 'linux',
      baseEnv: sealedBase,
      preserveUserDataPath: true
    })
    expect(bridged.env.MANTA_USER_DATA_PATH).toBe('/custom/manta-profile')
    expect(bridged.env.MANTA_AGENT_SESSION_ID).toBe('chat-1')
    expect(bridged.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(bridged.env.MANTA_MCP_STDIO_TARGET).toBeUndefined()

    // Default callers (manta mcp connect / exec) and non-structured shells still strip it.
    expect(
      prepareMcpCommandLaunch(server, process.cwd(), { platform: 'linux', baseEnv: sealedBase }).env
        .MANTA_USER_DATA_PATH
    ).toBeUndefined()
    expect(
      prepareMcpCommandLaunch(server, process.cwd(), {
        platform: 'linux',
        baseEnv: { MANTA_USER_DATA_PATH: '/custom/manta-profile', MANTA_STRUCTURED_SESSION: '' },
        preserveUserDataPath: true
      }).env.MANTA_USER_DATA_PATH
    ).toBeUndefined()
  })
})
