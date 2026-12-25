// Plain-Node runtime entrypoint loaded by `manta serve --supervise` update helpers after electron-vite replaces out/main.
export { evaluateMantadActivation } from './activation/mantad-activation-gate'
export {
  resolveMantadActivationReadinessTimeout,
  withMantadActivationLock
} from './activation/mantad-activation-lock'
export {
  MANTAD_ACTIVATION_FILENAME,
  withActivatedVersion
} from './activation/mantad-activation-record'
export { MANTAD_ACTIVATION_TRANSACTION_DIRNAME } from './activation/mantad-activation-transaction'
export { captureMantadActivationSnapshot } from './activation/mantad-activation-snapshot-capture'
export {
  readMantadCandidateProcess,
  mantadCandidateWasLastOwner,
  stopRecordedMantadCandidate
} from './activation/mantad-foreground-candidate-process'
export { putTransactionIncumbentBack } from './activation/mantad-transaction-incumbent'
export {
  readMantadActivationRecord,
  readMantadActivationRecordStrict,
  writeMantadActivationRecord
} from './activation/mantad-activation-record-store'
export {
  moveMantadRecordToNode,
  noteMantadBunFailure,
  readMantadRuntimeFallbackState
} from './activation/mantad-runtime-fallback-store'
export { recoverInterruptedMantadActivation } from './activation/mantad-activation-recovery'
export { writeMantadActivationTransaction } from './activation/mantad-activation-transaction-store'
export {
  createMantadActivationTransaction,
  withMantadActivationCandidateProcess,
  withMantadActivationCandidateReady,
  withMantadActivationIncumbentStopped,
  withMantadActivationSnapshot
} from './activation/mantad-activation-transaction-transitions'
export {
  initMantadHeldFenceTokenFile,
  MANTAD_HELD_FENCE_TOKENS_FILE_NAME
} from './activation/mantad-held-fence-tokens'
export { mantadSnapshotPath, recoverMantadIncumbent } from './activation/mantad-incumbent-recovery'
export { MANTAD_EXIT_CONFIGURATION } from '../mantad/serve-startup/mantad-configuration-exit'
export { MANTAD_SHUTDOWN_DEADLINE_MS } from '../mantad/host-lifecycle/managed-stop/mantad-stop-deadlines'
export { resolveMantadSlotIdentity } from './activation/mantad-recovery-slot'
export { rollBackUnchangedMantadActivation } from './activation/mantad-unchanged-state-rollback'
export { mantadSnapshotsRoot } from './host-state/mantad-snapshot-room'
export { execMantadStateMutationOr } from './host-state/mantad-state-mutation-exec'
export {
  captureMantadStateSnapshotCommand,
  mantadSnapshotDirName,
  parseMantadSnapshotCapture
} from './host-state/mantad-state-snapshot'
export { mantadSnapshotFailureReason } from './host-state/mantad-state-snapshot-space'
export { createLocalMantadHostTransport } from './install/mantad-local-host-transport'
export { readRemoteMantadBuildHash } from './install/mantad-remote-build-hash'
export { gcOldMantadVersions } from './install/mantad-remote-gc'
export { mantadRemoteBaseDir } from './install/mantad-remote-windows-node'
export { acquireProfileStateMaintenance } from '../persistence/profile-state/access/profile-state-access'
export { MANTAD_INSTALL_MODEL, remoteInstallVersionDirRegex } from './install/remote-install-model'
export { gcRemoteNodeRuntimeStore } from './install/remote-node-runtime-store-gc'
export {
  computeRemoteInstallDir,
  isRemoteInstallComplete
} from './install/remote-versioned-install'
export { getRemoteHostPlatform } from '../ssh/remote-host/ssh-remote-platform'
