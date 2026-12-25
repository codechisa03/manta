import type { Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { resolveHookCommandSourcePolicy } from '../../shared/workspace-setup/hooks/hook-command-source-policy'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import { parseMantaYaml } from '../../shared/workspace-setup/manta-yaml'
import { MAX_MANTA_YAML_BYTES } from '../../shared/workspace-setup/manta-yaml-file-limit'
import type { MantaHooks } from '../../shared/workspace-setup/manta-yaml-hook-types'
import { getEffectiveHooksFromConfig } from './effective-hook-config'
import { mantaYamlPath } from './manta-yaml-path'

const MAX_CACHED_MANTA_YAML_ENTRIES = 128

const cachedMantaYamlHooks = new Map<string, { fingerprint: string; hooks: MantaHooks | null }>()
const inFlightMantaYamlLoads = new Map<string, Promise<MantaHooks | null>>()

const statFingerprint = (s: Stats): string => `${s.mtimeMs}:${s.ctimeMs}:${s.size}:${s.ino}`

function rememberMantaYamlHooks(path: string, fingerprint: string, hooks: MantaHooks | null): void {
  cachedMantaYamlHooks.delete(path)
  cachedMantaYamlHooks.set(path, { fingerprint, hooks })
  if (cachedMantaYamlHooks.size > MAX_CACHED_MANTA_YAML_ENTRIES) {
    const oldest = cachedMantaYamlHooks.keys().next().value
    if (oldest !== undefined) {
      cachedMantaYamlHooks.delete(oldest)
    }
  }
}

export async function loadHooksAsync(repoPath: string): Promise<MantaHooks | null> {
  const yamlPath = mantaYamlPath(repoPath)
  let fileStats: Stats
  try {
    fileStats = await stat(yamlPath)
  } catch {
    cachedMantaYamlHooks.delete(yamlPath)
    return null
  }
  if (!fileStats.isFile() || fileStats.size > MAX_MANTA_YAML_BYTES) {
    cachedMantaYamlHooks.delete(yamlPath)
    return null
  }
  const fingerprint = statFingerprint(fileStats)
  const cached = cachedMantaYamlHooks.get(yamlPath)
  if (cached?.fingerprint === fingerprint) {
    rememberMantaYamlHooks(yamlPath, cached.fingerprint, cached.hooks)
    return cached.hooks
  }
  // Key pending loads by path + stat fingerprint so edits during an in-flight read never serve stale hooks.
  const loadKey = `${yamlPath}\0${fingerprint}`
  const pending = inFlightMantaYamlLoads.get(loadKey)
  if (pending) {
    return pending
  }
  const load = readNodeFileWithinLimit(yamlPath, MAX_MANTA_YAML_BYTES, { regularFileOnly: true })
    .then(({ buffer, stats: readStats }) => {
      const hooks = parseMantaYaml(buffer.toString('utf-8'))
      rememberMantaYamlHooks(yamlPath, statFingerprint(readStats), hooks)
      return hooks
    })
    .catch(() => {
      cachedMantaYamlHooks.delete(yamlPath)
      return null
    })
    .finally(() => {
      if (inFlightMantaYamlLoads.get(loadKey) === load) {
        inFlightMantaYamlLoads.delete(loadKey)
      }
    })
  inFlightMantaYamlLoads.set(loadKey, load)
  return load
}

export async function hasEffectiveArchiveScriptAsync(
  repo: WorkspaceHookOwner,
  worktreePath?: string,
  options: { canReadFilesystem?: () => Promise<boolean> } = {}
): Promise<boolean> {
  const localArchive = repo.hookSettings?.scripts.archive?.trim()
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(localArchive)
  })
  if (policy === 'local-only') {
    return Boolean(localArchive)
  }
  if (policy === 'run-both' && localArchive) {
    return true
  }
  if (options.canReadFilesystem && !(await options.canReadFilesystem())) {
    return false
  }
  const yamlHooks = await loadHooksAsync(worktreePath ?? repo.path)
  return Boolean(getEffectiveHooksFromConfig(repo, yamlHooks)?.scripts.archive)
}
