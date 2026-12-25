// What a paired server's removal or re-pair ends here: the Run work it held, and the questions this
// Manta's agents asked agents there.
import type { MantaRuntimeService } from '../../../manta-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationWorkerServer } from '../environment-transport'
import {
  closeRemoteRunLinksOfChangedPairing,
  closeRemoteRunLinksOfRemovedServer,
  remoteServerPin
} from '../../db/remote-owned/remote-run-links'
import { tellUnpairedPeerQuestions } from './peer-questions-out'
import { settleRemovedPairedServerAsks } from '../paired-server-asks/paired-server-ask-removal'

/** Its Runs' Tasks here fail with why, the askers still waiting on it are told, and what its agents
 *  asked here is settled and its switch goes. */
export function settleRemovedPairedServer(
  runtime: MantaRuntimeService,
  db: OrchestrationDb,
  environmentId: string,
  serverName: string
): void {
  const reason = `${serverName} was removed from this Manta's paired servers.`
  closeRemoteRunLinksOfRemovedServer(db, environmentId, reason, (handle, type) =>
    runtime.notifyMessageArrived(handle, type)
  )
  tellUnpairedPeerQuestions(runtime, db, { environmentId, serverName, reason })
  settleRemovedPairedServerAsks(runtime, environmentId)
}

/** Work and questions sent under an older pairing are lost with it. */
export function settleRepairedServer(
  runtime: MantaRuntimeService,
  db: OrchestrationDb,
  server: OrchestrationWorkerServer
): void {
  closeRemoteRunLinksOfChangedPairing(db, remoteServerPin(server), server.name, (handle, type) =>
    runtime.notifyMessageArrived(handle, type)
  )
  tellUnpairedPeerQuestions(runtime, db, { environmentId: server.environmentId, server })
}
