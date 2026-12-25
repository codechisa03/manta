import type { Store } from '../../loading-store/store'
import {
  listMantadMigrationSourceCutovers,
  setMantadMigrationJournalChangeListener
} from '../cutover-journals/mantad-migration-cutover-journal'

export function installMantadMigrationScrollbackRetention(
  userDataPath: string,
  store: Pick<Store, 'syncMantadMigrationScrollbackRetention'>
): void {
  const sync = (path: string): void => {
    try {
      // Retain bytes until durable commit/abort; closed tabs must still upload on retry.
      const pending = listMantadMigrationSourceCutovers(path).filter(
        (cutover) => cutover.phase === 'source-fenced' || cutover.phase === 'destination-staged'
      )
      store.syncMantadMigrationScrollbackRetention(pending.map((cutover) => cutover.manifest))
    } catch (error) {
      // An unreadable journal keeps whatever is held; releasing on a guess could lose bytes.
      console.warn('[mantad-migration] Could not sync scrollback retention:', error)
    }
  }
  setMantadMigrationJournalChangeListener(sync)
  sync(userDataPath)
}
