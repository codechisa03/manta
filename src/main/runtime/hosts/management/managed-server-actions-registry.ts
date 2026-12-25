/** Desktop main publishes managed-server actions for runtime RPC; headless hosts without a registry advertise none. */
import type {
  MantadManagedPastLiveTerminals,
  MantadManagedCancelStopResult,
  MantadManagedDeployResult,
  MantadManagedForgetResult,
  MantadManagedRecoveryResult,
  MantadManagedRollbackResult,
  MantadManagedRuntimeStatus,
  MantadManagedStopResult
} from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'

export type ManagedServerActions = {
  /** `terminalCensus: false` reports terminals as uncounted instead of asking the server. */
  status: (
    selector: string,
    options?: { terminalCensus?: boolean }
  ) => Promise<MantadManagedRuntimeStatus>
  update: (
    selector: string,
    force: boolean,
    pastLiveTerminals?: MantadManagedPastLiveTerminals,
    /** With force, accepts that terminals mantad runs itself end when the census cannot count them. */
    endInProcessTerminals?: boolean
  ) => Promise<MantadManagedDeployResult>
  rollback: (selector: string) => Promise<MantadManagedRollbackResult>
  /** `acceptChangedState` restores the snapshot over state a rejected build changed. */
  recover: (selector: string, acceptChangedState?: boolean) => Promise<MantadManagedRecoveryResult>
  stop: (selector: string) => Promise<MantadManagedStopResult>
  cancelStop: (selector: string) => Promise<MantadManagedCancelStopResult>
  forget: (selector: string) => Promise<MantadManagedForgetResult>
  /** Forget only while another saved entry still manages the same server. */
  forgetRedundant: (selector: string) => Promise<MantadManagedForgetResult>
}

let registered: ManagedServerActions | null = null

export function registerManagedServerActions(actions: ManagedServerActions | null): void {
  registered = actions
}

export function getManagedServerActions(): ManagedServerActions | null {
  return registered
}
