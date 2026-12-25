import { MantadBindAddressError } from '../../../shared/remote-runtime/mantad-lifecycle/mantad-bind-address'
import { MantadBundledRuntimeError } from '../runtime-launch/mantad-bundled-runtime'
import { MantadInstanceLockError } from '../instance-lock/mantad-data-root-privacy'
import { ProfileStateAccessError } from '../../persistence/profile-state/access/profile-state-access-error'
import { MANTAD_EXIT_CONFIGURATION } from './mantad-configuration-exit'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../../shared/app-lifecycle/launch/single-instance-exit-code'
import { MANTAD_EXIT_TERMINALS_NOT_DURABLE } from '../../../shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'
import { MantadTerminalsNotDurableError } from './mantad-serve-supervision'

export const MANTAD_EXIT_FAILED = 1

export function resolveMantadExitCode(error: unknown): number {
  // Supervisors wait for an existing holder instead of abandoning the host.
  if (
    error instanceof MantadInstanceLockError &&
    error.code === 'mantad_instance_lock_holder_unverifiable'
  ) {
    return SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE
  }
  if (error instanceof MantadTerminalsNotDurableError) {
    return MANTAD_EXIT_TERMINALS_NOT_DURABLE
  }
  return error instanceof MantadInstanceLockError ||
    error instanceof MantadBindAddressError ||
    error instanceof MantadBundledRuntimeError ||
    error instanceof ProfileStateAccessError
    ? MANTAD_EXIT_CONFIGURATION
    : MANTAD_EXIT_FAILED
}
