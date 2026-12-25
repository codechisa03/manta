import type { MantaRuntimeService } from '../../manta-runtime'

export const availableRevealWorkspace: MantaRuntimeService['prepareStructuredAgentSessionRevealWorkspace'] =
  async () => ({
    current: () => true,
    check: () => {},
    release: Object.assign(() => {}, { isCurrent: () => true })
  })
