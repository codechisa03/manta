// Clear the launching terminal’s inherited Manta identity so test branches depend on fixture env, not which agent launched runner.
// Clear the launching terminal's identity too: macOS /etc/zshrc and /etc/bashrc source /etc/{zsh,bash}rc_$TERM_PROGRAM.
for (const name of [
  'MANTA_AGENT_SESSION_ID',
  'MANTA_STRUCTURED_SESSION',
  'MANTA_WORKTREE_ID',
  'MANTA_WORKSPACE_ID',
  'MANTA_RUNTIME_SOURCE_ID',
  'MANTA_RUNTIME_SOURCE_INCARNATION',
  'MANTA_RUNTIME_SOURCE_PROFILE_PATH',
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'TERM_SESSION_ID'
]) {
  delete process.env[name]
}
