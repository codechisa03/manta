/** `manta open` launches carry this so Manta shows its window without taking the foreground. */
export const BACKGROUND_OPEN_ARG = '--manta-background-open'

export function argvRequestsBackgroundOpen(argv: readonly string[]): boolean {
  return argv.includes(BACKGROUND_OPEN_ARG)
}
