// Recovery whose relaunch's readiness wait ends early on a refused transport must leave the host as
// the old run to the startup deadline did: same answer, journal and fence, and no other command.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type * as InstallLockModule from '../install/remote-install-lock'
import { RemoteInstallLockBusyError } from '../install/remote-install-lock'
import type { MantadHostTransport } from '../install/mantad-host-transport'
import { FakeMantadHost, NEW, OLD } from './mantad-activation-host-test-harness'
import { recoverInterruptedMantadActivation } from './mantad-activation-recovery'
import { serializeMantadActivationTransaction } from './mantad-activation-transaction'
import {
  createMantadActivationTransaction,
  withMantadActivationStopRequest
} from './mantad-activation-transaction-transitions'
import { emptyMantadActivationRecord, withActivatedVersion } from './mantad-activation-record'

const transport = vi.hoisted((): { host: FakeMantadHost | null; readFailure: Error | null } => ({
  host: null,
  readFailure: null
}))
vi.mock('../../ssh/remote-exec/remote-exec-command', async (original) => ({
  ...(await original<typeof ExecCommandModule>()),
  execCommand: async (_conn: unknown, command: string) => {
    if (transport.readFailure && command.includes('mantad_readiness_polls')) {
      transport.host?.commands.push(command)
      throw transport.readFailure
    }
    return transport.host?.exec(command)
  }
}))
vi.mock('../install/remote-install-lock', async (original) => ({
  ...(await original<typeof InstallLockModule>()),
  acquireInstallLock: async (...args: Parameters<typeof InstallLockModule.acquireInstallLock>) => {
    if (!transport.host?.acquireFence(args[3])) {
      throw new RemoteInstallLockBusyError(args[1], 0)
    }
  }
}))

const START = 1_000_000
let now = START
const slot = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the simulated host answers every command.
  conn: {} as MantadHostTransport,
  host: getRemoteHostPlatform('linux-x64'),
  remoteHome: '/home/u',
  nodePath: '/usr/bin/node',
  userDataDir: '/home/u/.manta',
  bindHost: '127.0.0.1',
  port: 7777,
  readinessTimeoutMs: 180_000,
  // The wait's clock moves only when it sleeps.
  sleep: async (ms: number) => {
    now += ms
    vi.setSystemTime(now)
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  now = START
  vi.setSystemTime(now)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  transport.host = null
  transport.readFailure = null
})

it('retains the update journal while a claimed chat-preserving stop can still take effect', async () => {
  const host = FakeMantadHost.deployedOld()
  transport.host = host
  const transaction = createMantadActivationTransaction({
    transactionId: '8410e076-1e4d-4010-ac88-a366563df21d',
    candidateVersion: NEW,
    recordBefore: withActivatedVersion(emptyMantadActivationRecord(), OLD, null, new Date(0)),
    snapshotDirName: 'pre-0.2.0+bb01-1000',
    now: new Date(1000)
  })
  host.fence = true
  host.dispatched.add(transaction.transactionId)
  host.managedStop = 'stays-dispatched'
  host.journal = serializeMantadActivationTransaction(
    withMantadActivationStopRequest(
      transaction,
      {
        version: OLD,
        runtimeId: 'r1',
        instance: {
          pid: 1,
          startedAtMs: null,
          nonce: `nonce-${OLD}`,
          lockPath: '/home/u/.manta/mantad.lock'
        }
      },
      61_000
    )
  )
  expect(await recoverInterruptedMantadActivation(slot)).toMatchObject({
    outcome: 'refused',
    code: 'mantad_recovery_update_stop_unsettled'
  })
  expect(host.fence).toBe(true)
  expect(host.journal).toContain('stop-requested')
  expect(host.journal).toContain(transaction.transactionId)
  expect(host.activeVersion()).toBe(OLD)
})
