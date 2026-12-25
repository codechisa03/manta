/** Manta's Claude status hooks as a plugin folder, for a Claude whose config folder Manta never hooked. */
export const CLAUDE_HOOK_PLUGIN_DIR_ENV = 'MANTA_CLAUDE_HOOK_PLUGIN_DIR'

export const CLAUDE_HOOK_PLUGIN_NAME = 'manta-status-hooks'

// Base64 of the fixed `$ProgressPreference='SilentlyContinue'; ` lead every Manta -EncodedCommand hook starts with.
const MANTA_ENCODED_HOOK_LEAD =
  'JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsA'

/** Matches any Manta-managed hook command in a settings file: script paths with either separator (JSON-escaped), the native .exe, encoded PowerShell. */
export const CLAUDE_MANAGED_HOOK_COMMAND_PATTERN = String.raw`\.manta.{1,2}agent-hooks|manta-agent-hook\.exe|-EncodedCommand ${MANTA_ENCODED_HOOK_LEAD}`
