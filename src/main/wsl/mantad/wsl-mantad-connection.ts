/** One in-memory connection per distro: launch, stdio bridge and loopback-rewritten pairing. Rebind when mantad moves ports; the WSL host service persists onChange results. */
import type {
  WslMantadConnection,
  WslMantadConnectionDependencies
} from './wsl-mantad-connection-types'
import {
  assertWslDistroMayStart,
  isQuietConnectFailure,
  WslMantadConnectionSupersededError,
  WslMantadLaunchDeferredError,
  joinUnlessRefused,
  wslConnectFailureStatus
} from './wsl-mantad-connection-errors'
import type { WslHostUpdateIntent } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { StartedPortForward } from '../../ssh/port-forwarding/ssh-port-forward-provider'
import {
  wslAddProgressReporter,
  type WslMantadConnectionStatus
} from './wsl-mantad-connection-status'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import { defaultWslMantadEnvironmentId, deployAndLaunchWslMantad } from './wsl-mantad-deploy'
import type { WslMantadLaunch } from './wsl-mantad-launch-contract'
import { createWslMantadHostTransport } from './wsl-mantad-host-transport'
import { toSetAsideRefusal } from './wsl-mantad-set-aside-leftovers'
import { resolveWslMantadPairing } from './wsl-mantad-pairing-identity'
import * as pairing from './wsl-mantad-connect-pairing'
import { trackWslMantadHostEnvironment } from './wsl-mantad-host-environments'
import { listenWslMantadStdioBridgeOnPreferredPort } from './wsl-mantad-stdio-bridge'
import { refreshedWslMantadConnection } from './wsl-mantad-connection-refresh'
import { wslConnectDeploySpawns } from './wsl-mantad-connect-stop-fence'
import {
  assertBackgroundStillRunning,
  gateTransportOnBackgroundStops
} from './wsl-mantad-background-stop-fences'

export type WslMantadConnectOptions = pairing.WslConnectPairingOptions & {
  environmentId?: string
  label?: string
  /** Rebinds a port a persisted pairing offer already names; 0 or absent picks a free one. */
  localPort?: number
  intent?: WslHostUpdateIntent
  signal?: AbortSignal
  /** What `onChange` reports while this connect runs and once it is ready (liveness recovery). */
  status?: WslMantadConnectStatus
  /** No-boot reconnect: refuse unless this confirms the distro runs, right before any spawn. */
  requireRunning?: (distro: string) => Promise<boolean>
}

type WslMantadConnectStatus = { pending: WslMantadConnectionStatus; ready: WslMantadConnectionStatus }

const CONNECTING: WslMantadConnectionStatus = { state: 'connecting' }
const READY: WslMantadConnectionStatus = { state: 'ready', census: null }

type ActiveWslMantadConnection = {
  connection: WslMantadConnection
  forward: StartedPortForward
}

type InFlightWslMantadConnect = { promise: Promise<WslMantadConnection>; noBoot: boolean }

export class WslMantadConnectionManager {
  private readonly active = new Map<string, ActiveWslMantadConnection>()
  private readonly inFlight = new Map<string, InFlightWslMantadConnect>()
  private readonly generations = new Map<string, number>()

  constructor(private readonly dependencies: WslMantadConnectionDependencies = {}) {}

  /** Joins a connect already running for this distro rather than racing a second bridge. */
  ensure(distro: string, options: WslMantadConnectOptions = {}): Promise<WslMantadConnection> {
    const name = distro.trim()
    if (!name) {
      return Promise.reject(new Error('A WSL distro name is required'))
    }
    const key = wslDistroHolderKey(name)
    const pending = this.inFlight.get(key)
    if (pending) {
      if (pairing.joinsPendingConnect(options) && (!pending.noBoot || options.requireRunning)) {
        return joinUnlessRefused(pending.promise, options, () => this.ensure(distro, options))
      }
      // Update/Force needs its own deploy, and a connect that may boot can't ride on one that may
      // not (it would refuse a stopped distro the user asked for); run after it instead.
      const generation = this.generation(key)
      return pending.promise
        .catch(() => {})
        .then(() => {
          if (this.generation(key) !== generation) {
            throw new WslMantadConnectionSupersededError(name)
          }
          return this.ensure(distro, options)
        })
    }
    const status = options.status ?? { pending: CONNECTING, ready: READY }
    // Unchanged live refresh stays quiet; liveness recovery must publish.
    // A no-boot connect may be refused quietly, so it must not leave the row on "Connecting";
    // an explicit status (liveness recovery) is still published.
    if (options.status || (!this.active.has(key) && !options.requireRunning)) {
      this.dependencies.onChange?.(name, this.get(name), status.pending)
    }
    const operation = this.connect(name, key, options, status).catch((failure: unknown) => {
      const error = options.setAsideLeftovers ? toSetAsideRefusal(failure, name) : failure
      // Liveness owns reconnect status; superseded and no-boot-refused connects publish nothing.
      if (!options.status && !isQuietConnectFailure(error)) {
        this.dependencies.onChange?.(name, this.get(name), wslConnectFailureStatus(error))
      }
      throw error
    })
    const tracked: Promise<WslMantadConnection> = operation.finally(() => {
      if (this.inFlight.get(key)?.promise === tracked) {
        this.inFlight.delete(key)
      }
    })
    this.inFlight.set(key, { promise: tracked, noBoot: Boolean(options.requireRunning) })
    return tracked
  }

  /** Prefer persisted enrollment; only unrecorded hosts fall back to their live connection offer. */
  private async enrolledOffer(key: string, environmentId: string): Promise<PairingOffer | null> {
    const current = this.active.get(key)?.connection
    return (
      (await this.dependencies.getPairingOffer?.(environmentId)) ??
      (current?.environmentId === environmentId ? parsePairingCode(current.pairingOffer) : null)
    )
  }

  get(distro: string): WslMantadConnection | null {
    return this.active.get(wslDistroHolderKey(distro))?.connection ?? null
  }

  /** A connect is running for this distro, so `get` may still name the server it replaces. */
  isConnecting(distro: string): boolean {
    return this.inFlight.has(wslDistroHolderKey(distro))
  }

  /** Liveness reports a status change for a distro, with whatever connection it has now. */
  publish(distro: string, status: WslMantadConnectionStatus): void {
    this.dependencies.onChange?.(distro, this.get(distro), status)
  }

  list(): WslMantadConnection[] {
    return [...this.active.values()].map((entry) => entry.connection)
  }

  async close(distro: string): Promise<void> {
    const key = wslDistroHolderKey(distro)
    this.generations.set(key, this.generation(key) + 1)
    const entry = this.active.get(key)
    if (!entry) {
      return
    }
    await this.drop(key, entry)
    this.dependencies.onChange?.(entry.connection.distro, null, { state: 'closed' })
  }

  /**
   * Ends the loopback listener but keeps the published status: once mantad idled out or the distro
   * stopped, any dial to it would spawn wsl.exe and boot the distro again.
   */
  async retireListener(distro: string): Promise<void> {
    const key = wslDistroHolderKey(distro)
    const entry = this.active.get(key)
    // A user connect in flight owns the next entry; retiring it would undo that connect.
    if (entry && !this.inFlight.has(key)) {
      await this.drop(key, entry)
    }
  }

  /** Retires one bridge; unlike close, a connect queued behind it still runs. */
  private async drop(key: string, entry: ActiveWslMantadConnection): Promise<void> {
    if (this.active.get(key) === entry) {
      this.active.delete(key)
    }
    await entry.forward.close()
    trackWslMantadHostEnvironment(entry.connection, null)
  }

  async dispose(): Promise<void> {
    const keys = new Set([...this.active.keys(), ...this.inFlight.keys()])
    await Promise.all([...keys].map((key) => this.close(key)))
  }

  private generation(key: string): number {
    return this.generations.get(key) ?? 0
  }

  private async connect(
    distro: string,
    key: string,
    options: WslMantadConnectOptions,
    status: WslMantadConnectStatus
  ): Promise<WslMantadConnection> {
    // Taken before any await, so a close during the running-list read still supersedes this.
    const generation = this.generation(key)
    const stillCurrent = (): boolean => this.generation(key) === generation
    await assertWslDistroMayStart(distro, options.requireRunning, stillCurrent)
    const environmentId = options.environmentId ?? defaultWslMantadEnvironmentId(distro)
    const label = options.label ?? distro
    const target = { kind: 'wsl', id: environmentId, distro, label } as const
    const transport =
      this.dependencies.createTransport?.(target) ?? createWslMantadHostTransport({ target })
    const spawns = wslConnectDeploySpawns(distro, transport, this.dependencies, options)
    // Past a dial killed unasked (a terminate's first sign), a background connect proves it runs.
    const assertLive = async (): Promise<void> => {
      if (!stillCurrent()) {
        throw new WslMantadConnectionSupersededError(distro)
      }
      spawns.fence?.assertNotStopped()
      await assertBackgroundStillRunning(distro)
    }
    // Only a connect that showed "Connecting" says what it waits for and which step it is on.
    const quietProgress = Boolean(options.status || options.requireRunning)
    // A no-boot connect stays fenced until it ends: its listener's dials (pairing check) and a
    // pairing repair spawn wsl.exe after the deploy, and a stop heard then must refuse them.
    try {
      // Relaunch stopped mantad on each connect so distro restarts recover.
      const launch = await (this.dependencies.deployAndLaunch ?? deployAndLaunchWslMantad)(distro, {
        environmentId,
        label,
        intent: options.intent,
        pastLiveTerminals: options.pastLiveTerminals,
        setAsideLeftovers: options.setAsideLeftovers,
        pairedOffer: options.freshPairing ? null : await this.enrolledOffer(key, environmentId),
        signal: options.signal,
        ...wslAddProgressReporter((pending) => {
          if (!quietProgress && !this.active.has(key) && stillCurrent()) {
            this.dependencies.onChange?.(distro, null, pending)
          }
        }),
        ...spawns.options
      })
      if (launch.outcome === 'deferred') {
        throw new WslMantadLaunchDeferredError(launch)
      }
      await assertLive()
      const current = this.active.get(key)
      const enrolled = () => this.enrolledOffer(key, environmentId)
      const { paired, recovery, verifyIdentity } = await pairing.wslConnectPairing(
        this.dependencies,
        options,
        { environmentId, distro, enrolled }
      )
      if (
        current &&
        current.connection.remotePort === launch.port &&
        current.connection.environmentId === environmentId
      ) {
        const pairingOffer = await resolveWslMantadPairing(
          launch,
          current.connection.localPort,
          paired,
          verifyIdentity,
          recovery
        ).catch(async (error: unknown) => {
          // Retire the rejected bridge or publishing its stale token would overwrite pairing repaired by the gate.
          await this.drop(key, current)
          throw error
        })
        // A refused check dial reads as an unanswered bridge, which alone would not fail this.
        await assertLive()
        const announce = options.status ? status.ready : null
        return this.refreshOffer(key, current, launch, pairingOffer, announce)
      }
      // Port changes invalidate the old bridge; reuse its local port, else the recorded one, when possible.
      const preferredLocalPort =
        current?.connection.localPort ??
        options.localPort ??
        (await this.dependencies.recordedLocalPort?.(environmentId)) ??
        0
      if (current) {
        await this.drop(key, current)
        this.dependencies.onChange?.(distro, null, status.pending)
      }
      // Every dial (check, pairing, census, panes) honors a background sequence's held fence.
      const forward = await listenWslMantadStdioBridgeOnPreferredPort(
        gateTransportOnBackgroundStops(transport, distro),
        {
          environmentId,
          distro,
          remotePort: launch.port,
          localPort: preferredLocalPort,
          label: `Manta server in WSL: ${label}`
        },
        this.dependencies.listen
      )
      try {
        await assertLive()
        const pairingOffer = await resolveWslMantadPairing(
          launch,
          forward.entry.localPort,
          paired,
          verifyIdentity,
          recovery
        )
        await assertLive()
        const entry: ActiveWslMantadConnection = {
          forward,
          connection: {
            distro,
            environmentId,
            localPort: forward.entry.localPort,
            remotePort: launch.port,
            fullVersion: launch.fullVersion,
            pid: launch.pid,
            linuxUser: launch.linuxUser,
            defaultLinuxUser: launch.defaultLinuxUser,
            pairingOffer,
            deferredUpdate: launch.deferredUpdate ?? null,
            close: () => this.closeEntry(key, entry)
          }
        }
        this.active.set(key, entry)
        trackWslMantadHostEnvironment(entry.connection, entry.connection)
        this.dependencies.onChange?.(distro, entry.connection, status.ready)
        return entry.connection
      } catch (error) {
        await forward.close()
        throw error
      }
    } finally {
      spawns.dispose()
    }
  }

  private refreshOffer(
    key: string,
    entry: ActiveWslMantadConnection,
    launch: Extract<WslMantadLaunch, { outcome: 'ready' }>,
    pairingOffer: string,
    /** Reported even when nothing changed; null stays quiet then. */
    announce: WslMantadConnectionStatus | null
  ): WslMantadConnection {
    const refreshed = refreshedWslMantadConnection(entry.connection, launch, pairingOffer)
    if (refreshed) {
      entry.connection = refreshed
      this.active.set(key, entry)
    }
    trackWslMantadHostEnvironment(entry.connection, entry.connection)
    if (refreshed || announce) {
      this.dependencies.onChange?.(entry.connection.distro, entry.connection, announce ?? READY)
    }
    return entry.connection
  }

  private async closeEntry(key: string, entry: ActiveWslMantadConnection): Promise<void> {
    if (this.active.get(key) === entry) {
      await this.close(key)
    }
  }
}
