/** Moves an SSH host off a Bun server that keeps dying or stopped answering, onto the Node slot installed beside it. */
import {
  mantadRuntimePairOf,
  mantadSlotToRun
} from '../../../shared/remote-runtime/mantad-distribution/mantad-runtime-fallback'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { readMantadActivationRecord } from '../activation/mantad-activation-record-store'
import { readMantadActivationTransaction } from '../activation/mantad-activation-transaction-store'
import {
  mantadSlotDir,
  slotProvenStopped,
  stopMantadSlotKillingStuckBun,
  type MantadSlotOptions
} from '../activation/mantad-recovery-slot'
import {
  moveMantadRecordToNode,
  noteMantadBunFailure,
  readMantadRuntimeFallbackState
} from '../activation/mantad-runtime-fallback-store'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { MANTAD_PID_FILENAME } from '../install/mantad-remote-host-support'
import { mantadNodeSlotRuntimeCommand } from '../install/mantad-remote-runtime'
import { withReclaimableMantadFence } from './mantad-managed-wake'
import { mantadStopFreedTheHost } from '../install/mantad-remote-process-control'
import { preflightInstalledMantad } from '../install/mantad-remote-preflight'

const SILENT_FOR_MS = 2 * 60_000
// The readiness wait of a launch: a slow host may still be starting it.
const MAY_STILL_START_SECONDS = 180

/**
 * True once the record names the Node slot; the ordinary wake then starts it. False leaves the host as
 * it was: a Node server, no usable partner, or a Bun server still running that nobody showed to be stuck.
 */
export async function leaveFailedBunServer(
  options: MantadSlotOptions,
  cause: { reason: string; silent: boolean }
): Promise<boolean> {
  if (options.host.os !== 'linux') {
    return false
  }
  const { active } = await readMantadActivationRecord(options)
  const state = active ? await readMantadRuntimeFallbackState(options) : null
  const pair = state && mantadRuntimePairOf(state, active)
  if (!pair) {
    return false
  }
  const bunDir = mantadSlotDir(options, pair.bun)
  const nodeDir = mantadSlotDir(options, pair.node)
  // Proved again now: this host may have changed since the pair was installed.
  await preflightInstalledMantad({
    ...options,
    remoteInstallDir: nodeDir,
    fullVersion: pair.node,
    expectedRuntimeIdentity: { runtime: 'node', runtimeVersion: '*' }
  })
  const silentPid = cause.silent ? await silentBunServerPid(options, bunDir, nodeDir) : null
  if (cause.silent && silentPid === null) {
    return false
  }
  return withReclaimableMantadFence(
    options,
    async () => {
      if (
        (await readMantadActivationRecord(options)).active !== pair.bun ||
        (await readMantadActivationTransaction(options))
      ) {
        return false
      }
      const stopped =
        silentPid !== null
          ? mantadStopFreedTheHost(await stopMantadSlotKillingStuckBun(options, bunDir, silentPid))
          : await slotProvenStopped(options, bunDir, [nodeDir])
      if (!stopped) {
        return false
      }
      const noted = await noteMantadBunFailure(
        options,
        pair.bun,
        { kind: 'conclusive', reason: cause.reason },
        (error) => console.warn('[mantad] Could not save the host runtime choice:', error)
      )
      if (!noted || mantadSlotToRun(noted.state, pair.bun) !== pair.node) {
        return false
      }
      return (await moveMantadRecordToNode(options, noted.state, pair.bun)) !== null
    },
    () => false
  )
}

/** Asked on the host itself, so a slow or broken tunnel never counts as a stuck server; nor does a paused one. */
async function silentBunServerPid(
  options: MantadSlotOptions,
  bunDir: string,
  nodeDir: string
): Promise<number | null> {
  const script = [
    `const http = require('node:http'); const fs = require('node:fs');`,
    `const until = Date.now() + ${SILENT_FOR_MS};`,
    `const done = (word) => { console.log(word); process.exit(0); };`,
    `const pid = fs.readFileSync(process.argv[1], 'utf8').trim();`,
    `const stuck = () => { try { const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8').replace(/^.*[)] /su, '').split(' ');`,
    `return !'TtZX'.includes(stat[0]) && Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]) - stat[19] / 100 >= ${MAY_STILL_START_SECONDS}; } catch { return false; } };`,
    `const ask = () => { if (!stuck()) done('OTHER');`,
    `const request = http.get({ host: '127.0.0.1', port: ${options.port}, timeout: 15000 }, () => done('ANSWERED'));`,
    `request.on('timeout', () => request.destroy(new Error('silent')));`,
    `request.on('error', () => Date.now() >= until ? done(stuck() ? 'SILENT ' + pid : 'OTHER') : setTimeout(ask, 1000)); };`,
    `ask();`
  ].join(' ')
  const pidFile = joinRemotePath(options.host, bunDir, MANTAD_PID_FILENAME)
  const output = await execCommand(
    options.conn,
    `${mantadNodeSlotRuntimeCommand(options.host, nodeDir)}"$mantad_runtime" -e ${quotePosixShell(script)} ${quotePosixShell(pidFile)}`,
    { signal: options.signal, timeoutMs: SILENT_FOR_MS + 45_000 }
  )
  const pid = /^SILENT (\d+)$/u.exec(output.trim())?.[1]
  return pid ? Number(pid) : null
}
