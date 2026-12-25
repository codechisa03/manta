import {
  TerminalUpdateAdmissionClosedError,
  type TerminalUpdateAdmission
} from '../../../runtime/terminal/stop/terminal-update-admission'
import type { MantadManagedStopRequest } from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'

let runningTerminalAdmission: TerminalUpdateAdmission | null = null
// Shutdown can begin before the runtime binds terminal admission.
let stopBegan = false

export function bindMantadStopTerminalAdmission(admission: TerminalUpdateAdmission): void {
  runningTerminalAdmission = admission
  if (stopBegan) {
    admission.holdUntilExit()
  }
}

export function holdMantadTerminalAdmissionUntilExit(): void {
  stopBegan = true
  runningTerminalAdmission?.holdUntilExit()
}

/** The runtime's bound terminal admission gate; null before the runtime binds it. */
export function getMantadStopTerminalAdmission(): TerminalUpdateAdmission | null {
  return runningTerminalAdmission
}

export function mantadProviderSpawnAdmission(): (() => Promise<() => void>) | undefined {
  return runningTerminalAdmission || stopBegan ? admitMantadProviderRelaySpawn : undefined
}

export async function admitMantadProviderRelaySpawn(): Promise<() => void> {
  if (stopBegan || !runningTerminalAdmission) {
    throw new TerminalUpdateAdmissionClosedError()
  }
  return (await runningTerminalAdmission.admit(undefined)).release
}

export function ownsMantadStopAdmissionFence(request: MantadManagedStopRequest): boolean {
  return (
    request.admissionDeadline === undefined ||
    runningTerminalAdmission?.ownsFence(request.transactionId, request.admissionDeadline) === true
  )
}
