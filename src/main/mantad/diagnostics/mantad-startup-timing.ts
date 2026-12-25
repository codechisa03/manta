/** Startup phase timing for the real-distro lane; inert unless its launch env sets the variable. */
export const MANTAD_STARTUP_TIMING_ENV = 'MANTA_E2E_MANTAD_STARTUP_TIMING'

export const MANTAD_STARTUP_TIMING_PREFIX = '[mantad] startup timing '

/** Each phase's start and end, in ms since this process started. */
type MantadStartupPhase = [name: string, startMs: number, endMs: number]

export function createMantadStartupTiming(
  env: NodeJS.ProcessEnv = process.env,
  now: () => number = () => performance.now(),
  write: (line: string) => void = (line) => console.error(line),
  onPhaseStart?: (name: string) => void
) {
  const enabled = env[MANTAD_STARTUP_TIMING_ENV] === '1'
  const phases: MantadStartupPhase[] = []
  return {
    async time<T>(name: string, run: () => Promise<T>): Promise<T> {
      onPhaseStart?.(name)
      if (!enabled) {
        return run()
      }
      const startMs = now()
      try {
        return await run()
      } finally {
        phases.push([name, Math.round(startMs), Math.round(now())])
      }
    },
    /** One stderr line, so it lands in the slot log and never in the readiness stdout. */
    report(): void {
      if (enabled) {
        write(
          `${MANTAD_STARTUP_TIMING_PREFIX}${JSON.stringify({ readyMs: Math.round(now()), phases })}`
        )
      }
    }
  }
}

export function createMantadStartupTimingForHost(onPhaseStart?: (name: string) => void) {
  return createMantadStartupTiming(undefined, undefined, undefined, onPhaseStart)
}
