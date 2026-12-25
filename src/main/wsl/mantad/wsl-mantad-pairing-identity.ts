import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { ServeReadiness } from '../../server/serve-readiness'
import {
  MantadManagedIdentityError,
  mantadIdentityRefusal,
  verifyMantadPairingIdentity,
  type MantadTunnelIdentity
} from '../../managed-server/lifecycle/mantad-managed-tunnel-identity'
import { tunneledMantadPairingCode } from '../../managed-server/lifecycle/mantad-tunneled-pairing'
import { getPreferredPairingOffer } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  buildWithPairingRepair,
  type ManagedMantadPairingRecovery
} from '../../managed-server/lifecycle/mantad-managed-tunnel-pairing-recovery'
import type { WslMantadLaunch } from './wsl-mantad-launch-contract'

/** The managed repair gate a refused enrolled token goes through, for one WSL host. */
export type WslMantadPairingRecovery = Omit<ManagedMantadPairingRecovery, 'ensure'> & {
  environmentId: string
}

/** Reconnect with enrolled token/pinned host key. Repair refusal once through the gate and verify the replacement; startup offers are for enrollment only. */
export async function resolveWslMantadPairing(
  launch: Extract<WslMantadLaunch, { outcome: 'ready' }>,
  localPort: number,
  paired: PairingOffer | null,
  verifyIdentity = verifyWslMantadIdentity,
  recovery?: WslMantadPairingRecovery
): Promise<string> {
  const verified = (offer: PairingOffer | null) =>
    verifyWslMantadPairing(launch, localPort, offer, verifyIdentity)
  // First-time pairing has no enrolled token to repair.
  if (!recovery || !paired) {
    return verified(paired)
  }
  let pairingOffer = ''
  await withWslIdentityWording(launch.distro, () =>
    buildWithPairingRepair(
      {
        ...recovery,
        ensure: async (environment) => {
          pairingOffer = await verified(getPreferredPairingOffer(environment))
        }
      },
      recovery.environmentId,
      async () => {
        pairingOffer = await verified(paired)
      }
    )
  )
  return pairingOffer
}

/** An enrolled WSL host's proven refusal names WSL causes and fixes (#49180); a guess stays as it was. */
async function withWslIdentityWording(distro: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run()
  } catch (error) {
    const proven =
      error instanceof MantadManagedIdentityError &&
      (error.sealed || error.kind === 'replaced-server')
    throw proven ? MantadManagedIdentityError.wslHostServer(distro, error) : error
  }
}

async function verifyWslMantadPairing(
  launch: Extract<WslMantadLaunch, { outcome: 'ready' }>,
  localPort: number,
  paired: PairingOffer | null,
  verifyIdentity: typeof verifyWslMantadIdentity
): Promise<string> {
  const pairingOffer = tunneledMantadPairingCode(launch.readiness, localPort, paired)
  const identity = await verifyIdentity(pairingOffer, launch.readiness)
  // A reset, not a restart: the account's key differed before launch and the server serves another.
  if (identity.verdict === 'foreign' && launch.pairedKeyChanged && servesOtherKey(launch, paired)) {
    throw MantadManagedIdentityError.wslHostKeyChanged(launch.distro, identity.detail)
  }
  if (identity.verdict === 'foreign' || identity.verdict === 'unpaired') {
    throw mantadIdentityRefusal(launch.port, identity)
  }
  if (identity.verdict === 'unreachable') {
    console.warn(
      `[wsl] Manta server in ${launch.distro} did not answer its bridge: ${identity.detail}`
    )
  }
  return pairingOffer
}

/** False only when the server's own startup offer names the paired key; unknown counts as other. */
function servesOtherKey(
  launch: Extract<WslMantadLaunch, { outcome: 'ready' }>,
  paired: PairingOffer | null
): boolean {
  const { pairing } = launch.readiness
  const served = pairing.available ? parsePairingCode(pairing.url)?.publicKeyB64 : undefined
  return !served || served !== paired?.publicKeyB64
}

/** Whether the server behind a WSL bridge is the mantad that published `readiness`. */
export async function verifyWslMantadIdentity(
  pairingOffer: string,
  readiness: ServeReadiness
): Promise<MantadTunnelIdentity> {
  const offer = parsePairingCode(pairingOffer)
  return offer
    ? verifyMantadPairingIdentity(pairedRuntimeConnectionFromOffer(offer), {
        runtimeId: readiness.runtimeId || null
      })
    : { verdict: 'foreign', detail: 'The Manta server in WSL published an invalid pairing offer.' }
}
