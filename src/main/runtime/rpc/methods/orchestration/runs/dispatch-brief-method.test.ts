import { afterEach, describe, expect, it, vi } from 'vitest'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../core'
import { MantaRuntimeService } from '../../../../manta-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { peerCoordinatmantaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { COORDINATOR_PANE_KEY } from '../rpc-test-harness'
import { parseMantaSessionAddress } from '../../../../../../shared/agent-session/identity/manta-session-address'

type BriefResult = {
  dispatchId: string
  taskId: string
  fetchedAt: string | null
  preamble: string
}

function readBriefResult(value: unknown): BriefResult {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('dispatchId' in value) ||
    typeof value.dispatchId !== 'string' ||
    !('taskId' in value) ||
    typeof value.taskId !== 'string' ||
    !('fetchedAt' in value) ||
    (value.fetchedAt !== null && typeof value.fetchedAt !== 'string') ||
    !('preamble' in value) ||
    typeof value.preamble !== 'string'
  ) {
    throw new Error('Expected orchestration.brief receipt')
  }
  return {
    dispatchId: value.dispatchId,
    taskId: value.taskId,
    fetchedAt: value.fetchedAt,
    preamble: value.preamble
  }
}

async function callBrief(params: Record<string, unknown>, ctx: RpcContext): Promise<BriefResult> {
  const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
    (entry) => entry.name === 'orchestration.brief'
  )
  if (!method || isStreamingMethod(method)) {
    throw new Error('Expected orchestration.brief method')
  }
  const parsed = method.params ? method.params.parse(params) : params
  return readBriefResult(await method.handler(parsed, ctx))
}

describe('orchestration.brief RPC and CLI command', () => {
  const openDbs: OrchestrationDb[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    while (openDbs.length > 0) {
      openDbs.pop()?.close()
    }
  })

  function setupFixture() {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const runtime = new MantaRuntimeService(null)
    runtime.setOrchestrationDb(db)
    const run = db.createRun({
      objective: 'Brief test run',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: COORDINATOR_PANE_KEY
    })
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: COORDINATOR_PANE_KEY },
      maxDepth: 4,
      taskSpec: 'Ship the Windows worker delivery fix with tests.',
      taskRunId: run.id,
      startOptions: {
        agent: 'codex',
        launch: { effective: { model: 'gpt-5.2-codex', effort: 'high' } }
      },
      runtimeEpoch: 'epoch_1'
    })
    const { task, dispatch } = started
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey: 'tab_w:leaf_w',
      processIncarnation: 'inc_1',
      worktreeId: 'repo_1::C:\\Users\\alice\\repo',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'created'
    })
    vi.spyOn(runtime, 'getTerminalOrchestrationCliTarget').mockReturnValue({
      cliCommand: 'manta',
      runsOnNativeWindows: true,
      runsInAntigravity: false
    })
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) => {
      if (handle === 'term_worker') {
        return 'tab_w:leaf_w'
      }
      if (handle === 'term_coord') {
        return COORDINATOR_PANE_KEY
      }
      if (handle === 'term_foreign') {
        return 'tab_f:leaf_f'
      }
      return null
    })
    return { db, runtime, run, task, dispatch }
  }

  it('gives a clear error for a foreign worker, foreign session, foreign coordinator, or foreign peer', async () => {
    const { db, runtime, dispatch } = setupFixture()

    // Foreign worker terminal
    await expect(
      callBrief(
        { dispatch: dispatch.id },
        {
          runtime,
          orchestrationCompatibilityEvidence: {
            terminalHandle: 'term_foreign',
            paneKey: 'tab_f:leaf_f'
          }
        }
      )
    ).rejects.toThrow(`Dispatch ${dispatch.id} does not belong to this worker or Run.`)

    // Foreign chat session
    const foreignSessionId = parseMantaSessionAddress(
      'manta_session_id:11111111-1111-4111-8111-111111111111'
    )
    if (!foreignSessionId) {
      throw new Error('Expected valid Manta session address')
    }
    await expect(
      callBrief(
        { dispatch: dispatch.id },
        {
          runtime,
          orchestrationCaller: {
            address: `manta_session_id:${foreignSessionId}`,
            terminalHandle: null,
            paneKey: null,
            mantaSessionId: foreignSessionId,
            sessionId: foreignSessionId,
            workspaceId: 'repo_1::wt'
          }
        }
      )
    ).rejects.toThrow(`Dispatch ${dispatch.id} does not belong to this caller or Run.`)

    // Foreign paired peer coordinating a different Run
    const peerRun = db.peerRuns.admitPeerRun({
      peerFingerprint: 'fp_other',
      peerRun: {
        conversationId: 'conv_other',
        runId: 'run_home_other',
        label: 'RemoteMac'
      }
    })
    await expect(
      callBrief(
        { dispatch: dispatch.id },
        {
          runtime,
          orchestrationCaller: peerCoordinatmantaller(peerRun)
        }
      )
    ).rejects.toThrow(`Dispatch ${dispatch.id} is not in the Run RemoteMac coordinates here.`)
  })

  it('allows a token-carrying terminal worker without hook attestation to fetch its own brief on handle/pane match', async () => {
    const { db, runtime, dispatch } = setupFixture()
    // Non-hook agents (e.g. Pi, OpenCode) carry MANTA_AGENT_LAUNCH_TOKEN while verifier returns null.
    vi.spyOn(runtime, 'verifyOrchestrationCompatibilityCaller').mockReturnValue(null)
    const result = await callBrief(
      { dispatch: dispatch.id },
      {
        runtime,
        orchestrationCompatibilityEvidence: {
          terminalHandle: 'term_worker',
          paneKey: 'tab_w:leaf_w',
          launchToken: 'worker_launch_token'
        }
      }
    )
    expect(result.dispatchId).toBe(dispatch.id)
    expect(result.fetchedAt).toEqual(expect.any(String))
    expect(db.getDispatchContextById(dispatch.id)?.brief_fetched_at).toBe(result.fetchedAt)
  })

  it('enforces stamp semantics across unattributed shell, session assignee, session coordinator, and same-Run peer callers', async () => {
    const { db, runtime, dispatch } = setupFixture()

    // Unattributed shell caller (stripped env) stamps brief_fetched_at.
    const unattributed = await callBrief({ dispatch: dispatch.id }, { runtime })
    expect(unattributed.fetchedAt).toEqual(expect.any(String))

    // Session callers (assignee stamps, coordinator does not) and same-Run peer (does not stamp).
    const coordSessionId = parseMantaSessionAddress(
      'manta_session_id:22222222-2222-4222-8222-222222222222'
    )
    const workerSessionId = parseMantaSessionAddress(
      'manta_session_id:33333333-3333-4333-8333-333333333333'
    )
    if (!coordSessionId || !workerSessionId) {
      throw new Error('Expected valid Manta session addresses')
    }
    const sessionRun = db.createRun({
      objective: 'Session brief access run',
      coordinatorHandle: `manta_session_id:${coordSessionId}`,
      coordinatorPaneKey: null,
      coordinatorMantaSessionId: coordSessionId
    })
    const sessionTask = db.createTask({ runId: sessionRun.id, spec: 'Session access spec' })
    const sessionDispatch = db.createDispatchContext({
      taskId: sessionTask.id,
      assigneeHandle: `manta_session_id:${workerSessionId}`,
      creator: {
        kind: 'session',
        mantaSessionId: coordSessionId
      },
      maxDepth: 4
    })

    // Creator / Run coordinator session reads without stamping.
    const coordRead = await callBrief(
      { dispatch: sessionDispatch.id },
      {
        runtime,
        orchestrationCaller: {
          address: `manta_session_id:${coordSessionId}`,
          terminalHandle: null,
          paneKey: null,
          mantaSessionId: coordSessionId,
          sessionId: coordSessionId,
          workspaceId: 'repo_1::wt'
        }
      }
    )
    expect(coordRead.fetchedAt).toBeNull()

    // Same-Run peer coordinator reads without stamping.
    const samePeerRun = db.peerRuns.admitPeerRun({
      peerFingerprint: 'fp_same',
      peerRun: {
        conversationId: 'conv_same',
        runId: 'run_home_same',
        label: 'SameHome'
      }
    })
    const peerTask = db.createTask({ runId: samePeerRun.run_id, spec: 'Peer access spec' })
    const peerDispatch = db.createDispatchContext({
      taskId: peerTask.id,
      assigneeHandle: 'term_peer_worker',
      assigneePaneKey: 'tab_p:leaf_p',
      creator: { kind: 'system' },
      maxDepth: 4
    })
    const peerRead = await callBrief(
      { dispatch: peerDispatch.id },
      { runtime, orchestrationCaller: peerCoordinatmantaller(samePeerRun) }
    )
    expect(peerRead.fetchedAt).toBeNull()

    // Assignee session caller stamps brief_fetched_at.
    const assigneeRead = await callBrief(
      { dispatch: sessionDispatch.id },
      {
        runtime,
        orchestrationCaller: {
          address: `manta_session_id:${workerSessionId}`,
          terminalHandle: null,
          paneKey: null,
          mantaSessionId: workerSessionId,
          sessionId: workerSessionId,
          workspaceId: 'repo_1::wt'
        }
      }
    )
    expect(assigneeRead.fetchedAt).toEqual(expect.any(String))
  })
})
