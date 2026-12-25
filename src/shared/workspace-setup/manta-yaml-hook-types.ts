import type { ProjectSecretDeclaration } from '../project/project-config-types'

export type SetupRunPolicy = 'ask' | 'run-by-default' | 'skip-by-default'
export type SetupAgentStartupPolicy = 'start-immediately' | 'wait-for-setup'
export type HookCommandSourcePolicy = 'shared-only' | 'local-only' | 'run-both'

export type MantaProjectCommand = {
  name: string
  command: string
  description?: string
  port?: number
  icon?: string
}

export type MantaHooks = {
  scripts: {
    setup?: string // Runs after worktree is created
    initialize?: string // Runs on fresh checkout / cloud snapshot build
    refresh?: string // Runs when a cached checkout moves to a newer commit
    archive?: string // Runs before worktree is archived
  }
  setupAgentStartupPolicy?: SetupAgentStartupPolicy
  issueCommand?: string // Shared default command for linked GitHub issues
  defaultTabs?: MantaDefaultTabTemplate[] // Terminal tabs to create once for a new worktree
  commands?: MantaProjectCommand[] // Named on-demand project commands (test, lint, dev, etc.)
  secrets?: ProjectSecretDeclaration[] // Portable secret names only (never values or vault refs)
  environmentRecipes?: MantaVmRecipe[] // Project-scoped per-workspace environment recipes
  environmentRecipeDiagnostics?: MantaVmRecipeDiagnostic[] // Non-fatal validation issues from environmentRecipes
  worktree?: MantaWorktreeDefaults // Project-scoped defaults applied when a worktree is created
}

export type MantaWorktreeDefaults = {
  // Share large rebuildable directories such as node_modules across worktrees instead of copying installs.
  sharedDirectories?: string[]
  // Copy untracked files matching these relative paths/patterns (e.g. .env.local) into new worktrees.
  include?: string[]
}

export type MantaDefaultTabTemplate = {
  title?: string
  color?: string
  command?: string
}

export type EphemeralVmCheckoutMode = 'manta-worktree' | 'provisioned-root'

export type MantaVmRecipe = {
  id: string
  name: string
  create: string
  checkoutMode?: EphemeralVmCheckoutMode
  description?: string
  suspend?: string
  resume?: string
  destroy?: string
  destroyDisabled?: boolean
  // Per-mode wall-clock limits; manta.yaml accepts one number for every mode or a per-mode map.
  timeoutSeconds?: MantaVmRecipeTimeoutSeconds
  // Opt-in allowlist of Manta's environment variables the scripts receive (plus a safe base set).
  // Omitted means scripts inherit the full environment.
  passEnv?: string[]
}

export type MantaVmRecipeLifecycleMode = 'create' | 'suspend' | 'resume' | 'destroy'

export type MantaVmRecipeTimeoutSeconds = Partial<Record<MantaVmRecipeLifecycleMode, number>>

export type MantaVmRecipeDiagnostic = {
  index: number
  field?: string
  message: string
}

export type RepoHookSettings = {
  // Retain the old hook-UI mode so persisted state reads without migration.
  mode: 'auto' | 'override'
  setupRunPolicy?: SetupRunPolicy
  setupAgentStartupPolicy?: SetupAgentStartupPolicy
  commandSourcePolicy?: HookCommandSourcePolicy
  scripts: {
    setup: string
    devcontainerCommands?: string[]
    archive: string
  }
}

export type PersistedTrustedMantaHookEntry = {
  contentHash: string
  approvedAt: number
  /** Earlier approvals, newest first, so switching between branches' scripts doesn't re-prompt. */
  previousContentHashes?: string[]
}

export type PersistedTrustedMantaHookRepo = {
  all?: {
    approvedAt: number
  }
  setup?: PersistedTrustedMantaHookEntry
  initialize?: PersistedTrustedMantaHookEntry
  refresh?: PersistedTrustedMantaHookEntry
  commands?: PersistedTrustedMantaHookEntry
  archive?: PersistedTrustedMantaHookEntry
  issueCommand?: PersistedTrustedMantaHookEntry
  vmRecipe?: PersistedTrustedMantaHookEntry
}

export type PersistedTrustedMantaHooks = Record<string, PersistedTrustedMantaHookRepo>
