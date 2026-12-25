const MANTA_JOURNAL_SESSION_MARKER = '#manta-journal:'

export function buildMantaJournalSessionPath(dbPath: string, mantaSessionId: string): string {
  return `${dbPath}${MANTA_JOURNAL_SESSION_MARKER}${mantaSessionId}`
}

export function splitMantaJournalSessionPath(
  filePath: string
): { dbPath: string; mantaSessionId: string } | null {
  const index = filePath.lastIndexOf(MANTA_JOURNAL_SESSION_MARKER)
  if (index <= 0) {
    return null
  }
  const dbPath = filePath.slice(0, index)
  const mantaSessionId = filePath.slice(index + MANTA_JOURNAL_SESSION_MARKER.length)
  if (
    !mantaSessionId ||
    mantaSessionId.includes('/') ||
    mantaSessionId.includes('\\') ||
    mantaSessionId.includes('#')
  ) {
    return null
  }
  return { dbPath, mantaSessionId }
}

export function isMantaJournalSessionPath(filePath: string): boolean {
  return splitMantaJournalSessionPath(filePath) !== null
}
