import type {
  BundledSkillInstallResult,
  BundledSkillPlan
} from '../../skills/bundled/bundled-skill-plan'
import type {
  SkillDeletePlan,
  SkillDeleteResult
} from '../../skills/deletion/skill-delete-contract'

export type SkillRpcResults = {
  'skills.autoUpdateBundledManta': BundledSkillInstallResult
  'skills.delete': SkillDeleteResult
  'skills.executeBundledManta': BundledSkillInstallResult
  'skills.planBundledManta': BundledSkillPlan
  'skills.previewDelete': SkillDeletePlan
}
