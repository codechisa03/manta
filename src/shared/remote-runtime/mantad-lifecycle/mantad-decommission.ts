import type { MantadManagedRefusal } from './mantad-managed-runtime'
import type { MantadDaemonRetirementVerdict } from './mantad-stop-request'

export type MantadDecommissionResult =
  | {
      outcome: 'decommissioned'
      version: string
      /** The daemon's fate: `retired`, or kept with its terminals (`live`/`unverifiable`). */
      retirement: MantadDaemonRetirementVerdict
    }
  | MantadManagedRefusal
