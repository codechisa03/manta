import { ipcRenderer } from 'electron'
import type {
  MantaUninstallCommitPlanResult,
  MantaUninstallFinishAction,
  MantaUninstallPlan,
  MantaUninstallRunStepArgs,
  MantaUninstallStep
} from '../../../shared/uninstall/manta-uninstall-types'
import type { PreloadApi } from '../../api-types'

export const mantaUninstallApi = {
  getPlan: (): Promise<MantaUninstallPlan> => ipcRenderer.invoke('mantaUninstall:getPlan'),
  commitPlan: async (planId, onProgress): Promise<MantaUninstallCommitPlanResult> => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      plan: MantaUninstallPlan,
      step: MantaUninstallStep
    ): void => {
      if (plan.planId === planId) {
        onProgress(plan, step)
      }
    }
    ipcRenderer.on('mantaUninstall:progress', listener)
    try {
      return await ipcRenderer.invoke('mantaUninstall:commitPlan', planId)
    } finally {
      ipcRenderer.removeListener('mantaUninstall:progress', listener)
    }
  },
  runStep: (
    args: MantaUninstallRunStepArgs & { planId: string }
  ): Promise<MantaUninstallCommitPlanResult> => ipcRenderer.invoke('mantaUninstall:runStep', args),
  finish: (action: MantaUninstallFinishAction, planId: string): Promise<MantaUninstallPlan | null> =>
    ipcRenderer.invoke('mantaUninstall:finish', action, planId)
} satisfies PreloadApi['mantaUninstall']
