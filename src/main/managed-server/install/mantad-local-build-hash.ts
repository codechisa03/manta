import { join } from 'node:path'
import { hashMantadLauncher } from '../../../shared/remote-runtime/mantad-distribution/mantad-build-identity'
import { MANTAD_LAUNCHER_FILENAME } from '../../../shared/remote-runtime/mantad-distribution/mantad-artifacts'

export function computeLocalMantadBuildHash(localMantadDir: string): string {
  return hashMantadLauncher(join(localMantadDir, MANTAD_LAUNCHER_FILENAME))
}
