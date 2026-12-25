import { hostname } from 'node:os'
import type { MantaSignInServer } from '../../../shared/bots/hosts/host-manta-sign-in'

/** This host's name for its signed-out copy when it is a headless Manta server (`manta serve`, mantad),
 *  as `manta auth login` names it; null on a computer with Manta's window. */
export function mantaSignInServer(runtime: { servesWithoutWindow(): boolean }): MantaSignInServer {
  return runtime.servesWithoutWindow() ? hostname().slice(0, 256) : null
}
