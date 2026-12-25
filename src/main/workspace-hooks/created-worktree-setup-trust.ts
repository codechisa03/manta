import { createHash } from 'node:crypto'
import { resolveHookCommandSourcePolicy } from '../../shared/workspace-setup/hooks/hook-command-source-policy'
import { getSetupTrustContent } from '../../shared/workspace-setup/hooks/manta-hook-setup-config'
import {
  approvedMantaHookContentHashes,
  canUseRepoWideTrust
} from '../../shared/workspace-setup/hooks/manta-hook-trust-entries'
import type { MantaHooks } from '../../shared/workspace-setup/manta-yaml-hook-types'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import type {
  CreateWorktreeResult,
  SetupDecision,
  SetupTrustMismatch
} from '../../shared/worktree/create-types'
import type { ApprovedSetupHashes } from '../../shared/worktree/creation/approved-setup-hashes'
import type { WorktreeDefaultTabsLaunch } from '../../shared/worktree/creation/launch-types'
import { shouldRunSetupForCreate, type UnattendedSetupTrustContext } from './effective-hook-config'

/** Same digest as the renderer's hashMantaHookScript, so host and prompt hashes compare. */
export function hashMantaHookTrustContent(content: string): string {
  return createHash('sha256').update(content.trim()).digest('hex')
}

/**
 * Compare the created worktree's shared setup commands with what the client approved.
 * Undefined means run as decided: no approval was sent (older client), nothing shared would run, or it matches.
 */
export function checkCreatedWorktreeSetupTrust(
  repo: WorkspaceHookOwner,
  createdYamlHooks: MantaHooks | null,
  decision: SetupDecision | undefined,
  approved: ApprovedSetupHashes
): SetupTrustMismatch | undefined {
  const { approvedSetupHash, approvedSetupHashes } = approved
  if (approvedSetupHash === undefined && approvedSetupHashes === undefined) {
    return undefined
  }
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(repo.hookSettings?.scripts.setup?.trim())
  })
  const scriptContent = getSetupTrustContent(createdYamlHooks)
  if (policy === 'local-only' || !scriptContent || !wouldRunSetup(repo, decision)) {
    return undefined
  }
  const contentHash = hashMantaHookTrustContent(scriptContent)
  const matches = contentHash === approvedSetupHash || approvedSetupHashes?.includes(contentHash)
  return matches ? undefined : { contentHash, scriptContent }
}

/**
 * When a caller omits approval hashes (CLI, unarchive, older clients, or unpinned run),
 * shared manta.yaml commands may run only when the host has committed trust for this repo or content.
 */
export function sharedSetupLacksApproval(
  repo: WorkspaceHookOwner,
  createdYamlHooks: MantaHooks | null,
  decision: SetupDecision | undefined,
  approved: ApprovedSetupHashes,
  trust?: UnattendedSetupTrustContext
): boolean {
  if (approved.approvedSetupHash !== undefined || approved.approvedSetupHashes !== undefined) {
    return false
  }
  if (!wouldRunSetup(repo, decision)) {
    return false
  }
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(repo.hookSettings?.scripts.setup?.trim())
  })
  const scriptContent = getSetupTrustContent(createdYamlHooks)
  if (policy === 'local-only' || !scriptContent) {
    return false
  }
  const trustedHooks = trust?.trustedMantaHooks
  if (trustedHooks) {
    if (canUseRepoWideTrust(trustedHooks, trust?.repos ?? [repo], repo.id)) {
      return false
    }
    const contentHash = hashMantaHookTrustContent(scriptContent)
    if (approvedMantaHookContentHashes(trustedHooks, repo.id, 'setup').includes(contentHash)) {
      return false
    }
  }
  return true
}

/** True when the host skipped setup or command tabs on a created worktree due to trust checks. */
export function wasCreatedWorktreeSetupSkipped(
  result: Pick<CreateWorktreeResult, 'setupTrustMismatch' | 'setupReceipt'>
): boolean {
  return Boolean(
    result.setupTrustMismatch ||
    result.setupReceipt?.state === 'skipped' ||
    result.setupReceipt?.unapprovedSharedSetupSkipped
  )
}

function wouldRunSetup(repo: WorkspaceHookOwner, decision: SetupDecision | undefined): boolean {
  try {
    return shouldRunSetupForCreate(repo, decision)
  } catch {
    return false
  }
}

type DefaultTabsLaunch = WorktreeDefaultTabsLaunch | undefined

/** A skipped create opens only the command-less default tabs; an approved run adds the rest. */
export function defaultTabsWithoutCommands(defaultTabs: DefaultTabsLaunch): DefaultTabsLaunch {
  return filterDefaultTabs(defaultTabs, false)
}

export function defaultTabsWithCommands(defaultTabs: DefaultTabsLaunch): DefaultTabsLaunch {
  return filterDefaultTabs(defaultTabs, true)
}

function filterDefaultTabs(
  defaultTabs: DefaultTabsLaunch,
  withCommand: boolean
): DefaultTabsLaunch {
  const tabs = (defaultTabs?.tabs ?? []).filter(
    (tab) => Boolean(tab.command?.trim()) === withCommand
  )
  return defaultTabs && tabs.length > 0 ? { ...defaultTabs, tabs } : undefined
}
