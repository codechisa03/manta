/**
 * A same-version WSL connect takes one activation fence instead of two: the deploy confirms the
 * slot is installed and skips its own fence, then the wake's fence re-reads the record and starts
 * the slot if it stopped. A fence the snapshot saw held, another version active by then, or a busy
 * fence all run the full deploy and wake, as before.
 */
import { mantadRecoveryRefusalError } from '../../managed-server/activation/mantad-launch-blocked'
import type { MantadActivationRecord } from '../../managed-server/activation/mantad-activation-record'
import { wakeExpectedMantadUnderOneFence } from '../../managed-server/lifecycle/mantad-managed-wake'
import type {
  MantadDeployOptions,
  MantadDeployResult
} from '../../managed-server/install/mantad-remote-deploy'
import type { MantadSlotOptions } from '../../managed-server/activation/mantad-recovery-slot'

type DeployExtra = Pick<MantadDeployOptions, 'preRead' | 'sameVersionFencedByCaller'>

export async function deployWslMantadWithOneFence(
  slot: MantadSlotOptions,
  deploy: (extra: DeployExtra) => Promise<MantadDeployResult>,
  hinted: { preRead?: { record: MantadActivationRecord; fenceOpen: boolean } }
): Promise<{ deployed: MantadDeployResult; woken: boolean }> {
  if (!hinted.preRead?.fenceOpen) {
    return { deployed: await deploy(hinted), woken: false }
  }
  const first = await deploy({ ...hinted, sameVersionFencedByCaller: true })
  if (first.outcome !== 'already-active') {
    return { deployed: first, woken: false }
  }
  const wake = await wakeExpectedMantadUnderOneFence(slot, first.fullVersion)
  if (wake.outcome === 'replan' || wake.outcome === 'fenced') {
    // The host moved since the snapshot, so this deploy takes no hints.
    return { deployed: await deploy({}), woken: false }
  }
  if (wake.outcome === 'recovery-refused') {
    throw mantadRecoveryRefusalError(wake)
  }
  return { deployed: first, woken: true }
}
