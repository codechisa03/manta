import { join } from 'node:path'
import { prepareMantadSecretStore } from '../host-runtime/mantad-host-adapters'

export async function prepareMantadSecretStoreAndMigrate(userDataPath: string): Promise<void> {
  const { getSecretStore } = await import('../../../shared/secure-storage/secret-store')
  const { reportSecretProtectionGap } = await import('../../host/secret-protection-report')
  const { migratePlaintextCredentials, mantadCredentialRoot } =
    await import('./mantad-plaintext-credential-migration')
  // Keep sealing keys outside disposable MANTA_USER_DATA roots.
  if (await prepareMantadSecretStore(mantadCredentialRoot(), userDataPath)) {
    await migratePlaintextCredentials(getSecretStore())
  }
  reportSecretProtectionGap({ dataFile: join(userDataPath, 'manta-data.json') })
}
