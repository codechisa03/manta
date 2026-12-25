import type {
  MantaUninstallCommitPlanResult,
  MantaUninstallFinishAction,
  MantaUninstallPlan,
  MantaUninstallRunStepArgs,
  MantaUninstallStep
} from '../../../shared/uninstall/manta-uninstall-types'

export type MantaUninstallApi = {
  /** Reopening Settings replays the result of a completed cleanup. */
  getPlan: () => Promise<MantaUninstallPlan & { completed?: true }>
  /** Revalidate and run the entire confirmed plan, or ask to reconfirm. */
  commitPlan: (
    planId: string,
    onProgress: (plan: MantaUninstallPlan, step: MantaUninstallStep) => void
  ) => Promise<MantaUninstallCommitPlanResult>
  /** Runs one step and returns the whole plan with that step's entries updated. */
  runStep: (
    args: MantaUninstallRunStepArgs & { planId: string }
  ) => Promise<MantaUninstallCommitPlanResult>
  finish: (action: MantaUninstallFinishAction, planId: string) => Promise<MantaUninstallPlan | null>
}
