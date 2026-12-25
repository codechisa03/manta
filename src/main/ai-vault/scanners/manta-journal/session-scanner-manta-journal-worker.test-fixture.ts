import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import type * as MantaJournalWorker from './session-scanner-manta-journal-worker'

let client: MantaJournalWorker.MantaJournalSqliteWorkerClient | null = null

/** Mock factory body: route the journal worker API to a real reader thread running the source entry. */
export function realMantaJournalWorker(actual: typeof MantaJournalWorker): typeof MantaJournalWorker {
  const require = createRequire(import.meta.url)
  const loader = require.resolve('tsx/cjs')
  const entry = resolve('src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.ts')
  const current = () => {
    client ??= new actual.MantaJournalSqliteWorkerClient({
      workerFactory: () =>
        spawnWorkerThread(`require(${JSON.stringify(loader)}); require(${JSON.stringify(entry)})`, {
          name: 'manta-foreign-sqlite-reader',
          eval: true,
          execArgv: ['--conditions=manta-source']
        })
    })
    return client
  }
  return {
    ...actual,
    getMantaJournalSqliteClient: async () => current(),
    discoverMantaJournalRowsViaWorker: (args) => current().discover(args),
    parseMantaJournalSessionViaWorker: (args) => current().parse(args),
    captureMantaJournalSessionViaWorker: (args) => current().capture(args)
  }
}

export function disposeRealMantaJournalWorker(): void {
  client?.dispose()
  client = null
}
