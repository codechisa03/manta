/** Standalone compiled `mantad` executable names used by zero-Node distribution slots. */
export const MANTAD_STANDALONE_POSIX_EXECUTABLE = 'mantad'
export const MANTAD_STANDALONE_WINDOWS_EXECUTABLE = 'mantad.exe'

export function mantadStandaloneExecutable(target: string): string {
  return target === 'win32' || target.startsWith('win32-')
    ? MANTAD_STANDALONE_WINDOWS_EXECUTABLE
    : MANTAD_STANDALONE_POSIX_EXECUTABLE
}
