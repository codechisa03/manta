/** Bun loads macOS's own SQLite, so `manta-runtime` ships a current one beside the binary. */
export function bunAotSqliteLibraryPath(binaryPath: string): string {
  return `${binaryPath}.libsqlite3.dylib`
}
