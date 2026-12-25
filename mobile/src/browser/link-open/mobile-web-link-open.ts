import { openExternalLink } from '../../platform/external-links/external-link'
import type { MobileLinkOpenMode } from '../../storage/preferences'
import { isLoopbackHttpUrl } from '../../../../src/shared/workspace/ports/localhost-worktree-labels'

/**
 * Where a web link tapped in terminal output or chat opens. The phone's browser stands in
 * wherever no Manta browser tab can open (see useOpenUrlInManta).
 */
export function openMobileWebLink(
  url: string,
  mode: MobileLinkOpenMode,
  openInManta: ((url: string) => void) | undefined,
  ask: (url: string) => void
): void {
  // Why: a loopback URL names the host that printed it; the phone's own browser would load the phone.
  if (openInManta && isLoopbackHttpUrl(url)) {
    openInManta(url)
  } else if (mode === 'ask') {
    ask(url)
  } else if (mode === 'manta-browser' && openInManta) {
    openInManta(url)
  } else {
    openExternalLink(url)
  }
}
