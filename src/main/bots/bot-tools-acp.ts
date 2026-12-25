// An ACP agent's bot tools reach it as the `mcpServers` of the session it opens or reopens, sent over
// stdin, so they need no folder trust or config file, and a session started anywhere else never sees them.
import type { McpServer } from '../acp/generated/acp-protocol.generated'
import { acpMcpServer, withAbsoluteMcpCommands } from '../acp/launch/acp-mcp-server'
import { wrapAntigravityAcpMcpServers } from '../antigravity/antigravity-acp-mcp-servers'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { mcpServerSetKey } from '../mcp-servers/mcp-server-set-key'

export function acpBotMcpServers(tools: SessionMcpTools): McpServer[] {
  return tools.servers.map(acpMcpServer)
}

/** A launch's servers: Manta's (none when its tools are off) beside the agent's own, Manta's winning
 *  a shared name. `toolsKey` keys only Manta's; none when the agent's own couldn't be read (`ownRead`
 *  false: their names decide which of Manta's it gets), so no launch compares an unknown set. */
export async function acpLaunchServers(
  tools: SessionMcpTools,
  own: readonly McpServer[],
  toolsOff: unknown,
  ownRead: boolean,
  launchContext?: {
    agent: string
    dataDirectory: string
    /** `AcpLaunchSpec.absoluteMcpCommands`: the child environment and session folder each stdio
     *  command is resolved from. */
    absoluteCommandsIn?: { env: Readonly<Record<string, string>>; cwd: string }
  }
): Promise<{ mcpServers: McpServer[]; mantaMcpServerNames: string[]; toolsKey?: string }> {
  const rawManta = toolsOff ? [] : acpBotMcpServers(tools)
  const manta = launchContext
    ? await wrapAntigravityAcpMcpServers(
        launchContext.agent,
        rawManta,
        launchContext.dataDirectory,
        {
          botId: tools.botId
        }
      )
    : rawManta
  const mantaNames = new Set(rawManta.map((bot) => bot.name))
  const ownKept = own.filter((one) => !mantaNames.has(one.name))
  const absolute = launchContext?.absoluteCommandsIn
  const deliveredManta = absolute
    ? await withAbsoluteMcpCommands(manta, absolute.env, absolute.cwd)
    : manta
  const deliveredOwn = absolute
    ? await withAbsoluteMcpCommands(ownKept, absolute.env, absolute.cwd)
    : ownKept
  const mcpServers = [...deliveredManta, ...deliveredOwn]
  // The names as stored, so a PATH change alone never reads as different tools.
  return {
    mcpServers,
    mantaMcpServerNames: deliveredManta.map((server) => server.name),
    ...(ownRead ? { toolsKey: await mcpServerSetKey(manta) } : {})
  }
}
