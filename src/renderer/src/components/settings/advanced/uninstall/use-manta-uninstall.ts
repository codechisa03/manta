import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  MANTA_UNINSTALL_STEPS,
  type MantaUninstallFinishAction,
  type MantaUninstallPlan,
  type MantaUninstallRunStepArgs,
  type MantaUninstallStep
} from '../../../../../../shared/uninstall/manta-uninstall-types'
import {
  getMantaUninstallStepStates,
  markMantaUninstallStepFailed
} from '../../../../../../shared/uninstall/manta-uninstall-steps'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'
import { mergeMantaUninstallStepResult } from './manta-uninstall-plan-state'

export type MantaUninstallPhase = 'idle' | 'reconfirm' | 'running' | 'done'

function reviewPhase(plan: MantaUninstallPlan): MantaUninstallPhase {
  const hasResults = MANTA_UNINSTALL_STEPS.some((step) =>
    getMantaUninstallStepStates(plan, step).some(
      (state) => state === 'removed' || state === 'error' || state === 'kept-shared'
    )
  )
  return hasResults ? 'reconfirm' : 'idle'
}

export type MantaUninstallModel = {
  plan: MantaUninstallPlan | null
  loadFailed: boolean
  phase: MantaUninstallPhase
  runningStep: MantaUninstallStep | null
  /** `step` or `step:id` keys with a retry in flight. */
  retrying: ReadonlySet<string>
  start: () => void
  retry: (args: MantaUninstallRunStepArgs) => void
  reload: () => void
  finish: (action: MantaUninstallFinishAction) => void
}

export function mantaUninstallRetryKey(step: MantaUninstallStep, id?: string): string {
  return id ? `${step}:${id}` : step
}

const failureDetail = (): string =>
  translate('settings.uninstall.stepFailed', 'Manta could not finish this step.')

/** Main owns cleanup through Settings unmounts. This view observes progress and submits retries. */
export function useMantaUninstall(): MantaUninstallModel {
  const mountedRef = useMountedRef()
  const [plan, setPlan] = useState<MantaUninstallPlan | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [phase, setPhase] = useState<MantaUninstallPhase>('idle')
  const [runningStep, setRunningStep] = useState<MantaUninstallStep | null>(null)
  const [retrying, setRetrying] = useState<ReadonlySet<string>>(() => new Set())
  const loadGeneration = useRef(0)
  const planRef = useRef<MantaUninstallPlan | null>(null)

  const applyPlan = useCallback((next: MantaUninstallPlan): void => {
    planRef.current = next
    setPlan(next)
  }, [])

  const review = useCallback(
    (next: MantaUninstallPlan) => {
      applyPlan(next)
      setRunningStep(null)
      setRetrying(new Set())
      setPhase(reviewPhase(next))
      toast.info(
        translate(
          'settings.uninstall.planChanged',
          'The uninstall plan changed. Review it and confirm again.'
        )
      )
    },
    [applyPlan]
  )

  const reload = useCallback((): void => {
    const generation = ++loadGeneration.current
    setLoadFailed(false)
    window.api.mantaUninstall.getPlan().then(
      (next) => {
        if (mountedRef.current && generation === loadGeneration.current) {
          applyPlan(next)
          setPhase(next.completed ? 'done' : reviewPhase(next))
        }
      },
      (error) => {
        console.error('[uninstall] failed to read the uninstall plan:', error)
        if (mountedRef.current && generation === loadGeneration.current) {
          setLoadFailed(true)
        }
      }
    )
  }, [applyPlan, mountedRef])

  useEffect(() => {
    reload()
  }, [reload])

  const start = useCallback((): void => {
    const planId = plan?.planId
    if (!planId || (phase !== 'idle' && phase !== 'reconfirm')) {
      return
    }
    loadGeneration.current += 1
    setPhase('running')
    void (async () => {
      let committed: Awaited<ReturnType<typeof window.api.mantaUninstall.commitPlan>>
      try {
        committed = await window.api.mantaUninstall.commitPlan(planId, (next, step) => {
          if (mountedRef.current) {
            applyPlan(next)
            setRunningStep(step)
          }
        })
      } catch (error) {
        console.error('[uninstall] failed to validate uninstall plan:', error)
        if (mountedRef.current) {
          setRunningStep(null)
          toast.error(failureDetail())
          setLoadFailed(true)
          setPhase(reviewPhase(plan))
        }
        return
      }
      if (!mountedRef.current) {
        return
      }
      if (committed.status === 'reconfirm') {
        review(committed.plan)
        return
      }
      applyPlan(committed.plan)
      setRunningStep(null)
      setPhase('done')
    })()
  }, [applyPlan, mountedRef, phase, plan, review])

  const retry = useCallback(
    (args: MantaUninstallRunStepArgs): void => {
      const planId = plan?.planId
      if (!planId || phase !== 'done') {
        return
      }
      const keys = args.only?.map((id) => mantaUninstallRetryKey(args.step, id)) ?? [
        mantaUninstallRetryKey(args.step)
      ]
      setRetrying((prev) => new Set([...prev, ...keys]))
      const fold = (update: (current: MantaUninstallPlan) => MantaUninstallPlan): void => {
        if (mountedRef.current && planRef.current?.planId === planId) {
          // Into the latest plan, since retries can finish out of order.
          applyPlan(update(planRef.current))
        }
      }
      window.api.mantaUninstall
        .runStep({ ...args, planId })
        .then(
          (next) => {
            if (!mountedRef.current || planRef.current?.planId !== planId) {
              return
            }
            if (next.status === 'reconfirm') {
              review(next.plan)
              return
            }
            fold((current) => mergeMantaUninstallStepResult(current, next.plan, args))
          },
          (error) => {
            console.error(`[uninstall] retry of ${args.step} failed:`, error)
            fold((current) => markMantaUninstallStepFailed(current, args, failureDetail()))
          }
        )
        .finally(() => {
          if (mountedRef.current) {
            setRetrying((prev) => new Set([...prev].filter((key) => !keys.includes(key))))
          }
        })
    },
    [applyPlan, mountedRef, phase, plan, review]
  )

  const finish = useCallback(
    (action: MantaUninstallFinishAction): void => {
      const planId = plan?.planId
      if (!planId || phase !== 'done') {
        return
      }
      window.api.mantaUninstall
        .finish(action, planId)
        .then((updated) => {
          if (!updated || !mountedRef.current || planRef.current?.planId !== planId) {
            return
          }
          if (updated.planId === planId) {
            applyPlan(updated)
          } else {
            review(updated)
          }
        })
        .catch((error) => {
          console.error(`[uninstall] finish(${action}) failed:`, error)
          toast.error(translate('settings.uninstall.finishFailed', 'Manta could not do that.'))
        })
    },
    [applyPlan, mountedRef, phase, plan, review]
  )

  return { plan, loadFailed, phase, runningStep, retrying, start, retry, reload, finish }
}
