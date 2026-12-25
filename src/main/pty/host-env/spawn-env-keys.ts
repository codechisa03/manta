import { MANTA_AGENT_SESSION_ID_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { MANTA_STRUCTURED_SESSION_ENV } from '../../../shared/agent-launch/environment/structured-session-marker'
import {
  MANTA_SCRUB_SAFE_LAUNCH_ENV,
  MANTA_SCRUB_SAFE_PANE_ENV
} from '../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'

export const AGENT_HOOK_RUNTIME_ENV_KEYS = [
  'MANTA_AGENT_HOOK_PORT',
  'MANTA_AGENT_HOOK_TOKEN',
  'MANTA_AGENT_HOOK_ENV',
  'MANTA_AGENT_HOOK_VERSION',
  'MANTA_AGENT_HOOK_TRANSPORT',
  'MANTA_AGENT_HOOK_ENDPOINT',
  CLAUDE_HOOK_PLUGIN_DIR_ENV,
  // Remove the reverted inherited path still present in older PTYs (#2778).
  'MANTA_CLAUDE_AGENT_STATUS_SETTINGS'
] as const

export const AGENT_PANE_HOOK_ENV_KEYS = [
  'MANTA_PANE_KEY',
  'MANTA_TAB_ID',
  'MANTA_WORKTREE_ID',
  'MANTA_AGENT_LAUNCH_TOKEN',
  MANTA_SCRUB_SAFE_PANE_ENV,
  MANTA_SCRUB_SAFE_LAUNCH_ENV,
  ...AGENT_HOOK_RUNTIME_ENV_KEYS
] as const

// Inherited structured-session IDs would make every pane claim the parent orchestration caller.
export const MANTA_AGENT_SESSION_CALLER_ENV_KEYS = [
  MANTA_AGENT_SESSION_ID_ENV,
  MANTA_STRUCTURED_SESSION_ENV
] as const
