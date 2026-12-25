import type { AppState } from '../../types'
import {
  agentCliPolicy,
  effectiveAgentCliUpdateMode
} from '../../../../../shared/updater/agent-cli-update-mode'

export function selectAgentCliMode({ settings, mantaProfileAuthStatus }: AppState) {
  return effectiveAgentCliUpdateMode(settings, agentCliPolicy(mantaProfileAuthStatus))
}
