import type { ChildProcess } from 'node:child_process'
import type { ProcessSpec } from '@manta/process-host/process-spec'
import type { CandidateSupervisionHandoff } from './serve-mantad-candidate-launch'
import type { RejectedMantadCandidate } from './serve-mantad-bun-failures'

/** A committed candidate that is still running, for ordinary supervision to adopt. */
export type RunningMantadCandidate = {
  version: string
  isBun: boolean
  startedAt: number
  spec: ProcessSpec
  child: ChildProcess
  handoff: CandidateSupervisionHandoff
}

export type SupervisedMantadCutoverResult =
  | { kind: 'none' }
  /** `running` is null when the child ended during the commit: boot the committed slot. */
  | { kind: 'activated'; running: RunningMantadCandidate | null }
  /** State is proven as the incumbent left it: start the incumbent again. */
  | {
      kind: 'rolled-back'
      /** The candidate could not serve, and it was a Bun build or its runtime is gone. */
      rejected?: RejectedMantadCandidate
    }
  | { kind: 'interrupted' }
  /** Fence, journal and snapshot are retained; nothing may be started against this profile. */
  | { kind: 'fenced'; reason: string }
  /** The journal decides at the next boot selection. */
  | { kind: 'unresolved'; reason: string }
