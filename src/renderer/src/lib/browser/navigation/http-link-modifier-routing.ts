/** Shift traditionally forces system browser; the inversion setting instead chooses the other destination when system is already default. */
export function resolveModifierRouting(
  modifierHeld: boolean,
  openLinksInApp: boolean,
  modifierInverts: boolean
): { wantsManta: boolean; wantsSystemBrowser: boolean } {
  if (!modifierHeld) {
    return { wantsManta: false, wantsSystemBrowser: false }
  }
  if (!modifierInverts) {
    return { wantsManta: false, wantsSystemBrowser: true }
  }
  return { wantsManta: !openLinksInApp, wantsSystemBrowser: openLinksInApp }
}
