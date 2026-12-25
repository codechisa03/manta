/** Only rollback-owned state: omit regenerable data and state owned by surviving processes. */
export const MANTAD_SNAPSHOT_MEMBERS = [
  'manta-profile-index.json',
  // Legacy layouts still supply migration input.
  'manta-data.json',
  'profiles',
  // Preserve cross-profile move recovery across server rollback.
  'profile-move-intents'
] as const

export const MANTAD_STATE_RESTORE_STAGE_DIRNAME = '.mantad-state-restore-stage'

export const MANTAD_STATE_MUTATION_LOCK_DIRNAME = 'mantad-state-mutation.lock'

/** Live mutations outlast stale windows; refresh their activation fence until owner exit. */
export const MANTAD_STATE_MUTATION_FENCE_HEARTBEAT_SECONDS = 60
/** Require several missed beats before reclaiming an exited desktop's lock. */
export const MANTAD_EXITED_OWN_LOCK_QUIET_SECONDS = 3 * MANTAD_STATE_MUTATION_FENCE_HEARTBEAT_SECONDS

export const MANTAD_STATE_MUTATION_BUSY = 'STATE_MUTATION_BUSY'
export const MANTAD_STATE_MUTATION_DEADLINE = 'STATE_MUTATION_DEADLINE'

/** Windows uses a directory snapshot instead of POSIX state.tar. */
export const MANTAD_WINDOWS_SNAPSHOT_STATE_DIRNAME = 'state'

export const MANTAD_SNAPSHOT_FAILURE = 'SNAPSHOT_FAILURE'
