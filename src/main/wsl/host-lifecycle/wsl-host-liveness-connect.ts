/** How the WSL host connector hands a connect to liveness. */
import type { WslMantadConnection } from '../mantad/wsl-mantad-connection-types'
import type { WslMantadConnectIntent } from '../mantad/wsl-mantad-connection-status'
import { whileBackgroundFenced } from '../mantad/wsl-mantad-connect-stop-fence'

/**
 * A no-boot connect holds a stop fence through its arm, so a terminate heard (or a wsl.exe it
 * killed) after the deploy refuses the arm's reads and watch too. A user connect holds none.
 */
export function connectWslHostLiveness(
  liveness: {
    connect(distro: string, options: WslMantadConnectIntent): Promise<WslMantadConnection>
  },
  distro: string,
  options: WslMantadConnectIntent,
  noBoot: boolean
): Promise<WslMantadConnection> {
  return noBoot
    ? whileBackgroundFenced(distro, () => liveness.connect(distro, options))
    : liveness.connect(distro, options)
}
