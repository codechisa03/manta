import { stripCredentialsFromMessage } from '../../git/remotes/git-remote-error'
import type { MantaVmRecipe } from '../../workspace-setup/manta-yaml-hook-types'

export function getProvisionedRootRecipeRepoUrl(
  checkoutMode: MantaVmRecipe['checkoutMode'],
  remoteUrl: string | undefined
): string | undefined {
  if (checkoutMode !== 'provisioned-root' || !remoteUrl) {
    return undefined
  }
  return stripCredentialsFromMessage(remoteUrl)
}
