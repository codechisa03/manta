/** How this copy of Manta was installed; decides the last step the user takes to delete the app. */
export type MantaUninstallInstallKind =
  | 'mac-app'
  | 'mac-homebrew'
  | 'windows-installer'
  | 'linux-appimage'
  | 'linux-package'
  | 'unknown'

/** One part of the cleanup, run in this order. */
export type MantaUninstallStep =
  | 'agent-hooks'
  | 'cli-command'
  | 'background-service'
  | 'hook-scripts'
  | 'ssh-hosts'
  | 'terminal-daemon'

export const MANTA_UNINSTALL_STEPS: readonly MantaUninstallStep[] = [
  'agent-hooks',
  'cli-command',
  'background-service',
  'hook-scripts',
  'ssh-hosts',
  // Last, so no other step depends on it; it ends the user's open terminals.
  'terminal-daemon'
]

/**
 * `kept-shared`: another Manta build still uses it, so it stays.
 * `needs-user`: Manta can't do it from here (an offline SSH host); the entry names what to run.
 */
export type MantaUninstallEntryState = 'present' | 'removed' | 'kept-shared' | 'needs-user' | 'error'

/** A file Manta changes; `mantaData` is set when it sits in Manta's own data folder. */
export type MantaUninstallPath = {
  /** The full path, with the home folder shown as `~`. */
  path: string
  /** `relative` is the part after the account home or the data folder. */
  mantaData: { kind: 'codex-account' | 'app-data'; relative: string } | null
}

export type MantaUninstallAgentEntry = {
  agent: string
  /** Every file Manta changes or deletes for this agent. */
  paths: MantaUninstallPath[]
  state: MantaUninstallEntryState
  /** One short line, e.g. "Permission denied". */
  detail: string | null
}

export type MantaUninstallHostEntry = {
  hostId: string
  label: string
  connected: boolean
  state: MantaUninstallEntryState
  detail: string | null
}

export type MantaUninstallSimpleEntry = {
  /** What the row shows on the right: a path, a command name, or a service label. */
  location: string
  state: MantaUninstallEntryState
  detail: string | null
  /** Internal, not rendered: the directory the background service units were found in when planned. */
  unitDirectory?: string
}

/** What would change, and after a step runs, what did. Steps with nothing to do are null or empty. */
export type MantaUninstallPlan = {
  /** Main retains the approved daemon identities for this preview. */
  readonly planId?: string
  installKind: MantaUninstallInstallKind
  agents: MantaUninstallAgentEntry[]
  cliCommand: (MantaUninstallSimpleEntry & { commandName: string }) | null
  backgroundService: MantaUninstallSimpleEntry | null
  hookScripts: MantaUninstallSimpleEntry | null
  hosts: MantaUninstallHostEntry[]
  /** This machine's terminal daemon, present only while one is running; stopping it ends open terminals. */
  terminalDaemon: MantaUninstallSimpleEntry | null
  /** Set when another Manta build (stable, RC or dev) still uses the shared hooks. */
  otherMantaBuildName: string | null
  /** The app bundle, AppImage or install folder to reveal, when there is one. */
  appPath: string | null
  /** The command that deletes the app when the OS needs one (Homebrew, apt, dnf). */
  removeAppCommand: string | null
}

export type MantaUninstallCommitPlanResult =
  | { status: 'committed'; plan: MantaUninstallPlan }
  | { status: 'reconfirm'; plan: MantaUninstallPlan }

export type MantaUninstallRunStepArgs = {
  step: MantaUninstallStep
  /** Retry only these agents or hosts. */
  only?: string[]
}

export type MantaUninstallFinishAction = 'quit' | 'reveal-app' | 'open-windows-uninstaller'
