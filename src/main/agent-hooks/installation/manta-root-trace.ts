import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  knownMantaAccountRoots,
  readMantaRootTrace,
  savedMantaProfileMarkers,
  type MantaRootTrace
} from '../../../shared/agent-hook-listener/configuration/manta-root-trace-read'

let traceAtEntry: MantaRootTrace = 'unknown'

export { knownMantaAccountRoots, readMantaRootTrace, savedMantaProfileMarkers, type MantaRootTrace }

export function captureMantaRootTraceAtEntry(
  roots: readonly string[],
  savedProfileMarkers: readonly string[]
): void {
  traceAtEntry = readMantaRootTrace(roots, savedProfileMarkers)
}

export function desktopMantaEntryTraceInput(
  desktopApp: { getPath(name: 'appData'): string; getName(): string },
  userDataPath: string,
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env
): [roots: string[], savedProfileMarkers: string[]] {
  const appDataPath = desktopApp.getPath('appData')
  const trimmedName = desktopApp.getName().trim()
  return [
    [
      userDataPath,
      ...(trimmedName ? [join(appDataPath, trimmedName)] : []),
      ...knownMantaAccountRoots(home, env, [appDataPath])
    ],
    savedMantaProfileMarkers(userDataPath)
  ]
}

export const mantaRootTraceAtEntry = (): MantaRootTrace => traceAtEntry
