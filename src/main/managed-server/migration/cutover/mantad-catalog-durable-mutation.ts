import type { MantadMigrationCatalogState } from '../../../../shared/mantad-migration/mantad-migration-manifest'

export async function resolveDurableMantadCatalogMutation(
  mutate: () => Promise<MantadMigrationCatalogState>,
  read: () => Promise<MantadMigrationCatalogState>,
  accepted: (state: MantadMigrationCatalogState) => boolean
) {
  try {
    return await mutate()
  } catch (mutationError) {
    let observed: MantadMigrationCatalogState
    try {
      observed = await read()
    } catch {
      throw mutationError
    }
    if (!accepted(observed)) {
      throw mutationError
    }
  }
  // State reads may reflect unflushed mutations; an idempotent acknowledgment proves durability.
  return mutate()
}
