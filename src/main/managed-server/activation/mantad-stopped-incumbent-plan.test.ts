import { describe, expect, it } from 'vitest'
import {
  UNVERIFIABLE_MANTAD_TERMINAL_CENSUS,
  type MantadTerminalCensus
} from '../../../shared/remote-runtime/mantad-lifecycle/mantad-terminal-census'
import { emptyMantadActivationRecord } from './mantad-activation-record'
import { planMantadUpdate, type MantadUpdateForce } from './mantad-update-plan'

const record = {
  ...emptyMantadActivationRecord(),
  active: '0.1.0+old',
  activatedAt: '2026-11-01T00:00:00.000Z'
}
const facts = { protocolVersion: 63, previousProtocolVersions: [61] }

// What the WSL incumbent reader reports once a failed wake left mantad proven dead (#52171).
const stopped: MantadTerminalCensus = {
  ...UNVERIFIABLE_MANTAD_TERMINAL_CENSUS,
  inProcessSessions: 0,
  incumbentStopped: true,
  unansweredBecause: 'mantad 0.1.0+old is not running and could not be started: boom'
}

function plan(daemons: number[] | undefined, force?: MantadUpdateForce) {
  return planMantadUpdate({
    record,
    candidateVersion: '0.1.0+new',
    census: stopped,
    candidateDaemonProtocol: facts,
    ...(daemons ? { hostDaemonProtocols: daemons } : {}),
    ...(force !== undefined ? { force } : {})
  })
}

describe('planning an update past a stopped incumbent', () => {
  it('offers force past an attachable live daemon and keeps it', () => {
    expect(plan([61])).toMatchObject({
      action: 'defer',
      code: 'mantad_update_terminal_census_unavailable',
      forceable: true
    })
    // Plain Force (intent force) sends 'live-terminals'; it must pass too, keeping the daemon.
    expect(plan([61], 'live-terminals')).toMatchObject({
      action: 'proceed',
      preservesLiveDaemon: true
    })
    expect(plan([61], true)).toMatchObject({ action: 'proceed', preservesLiveDaemon: true })
  })

  it('never forces past a daemon the candidate cannot attach', () => {
    expect(plan([59], true)).toMatchObject({
      action: 'defer',
      code: 'mantad_update_strands_live_terminals'
    })
  })
})
