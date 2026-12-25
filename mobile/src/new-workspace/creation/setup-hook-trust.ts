import type { PersistedTrustedMantaHooks } from '../../../../src/shared/workspace-setup/manta-yaml-hook-types'
import {
  canUseRepoWideTrust,
  isMantaHookContentApproved,
  isMantaHookRepoIdOnSeveralHosts,
  type MantaHookTrustKind,
  withMantaHookRepoAlwaysTrusted,
  withMantaHookScriptConfirmed
} from '../../../../src/shared/workspace-setup/hooks/manta-hook-trust-entries'
import { EMPTY_MANTA_HOOK_CONTENT_HASH } from '../../../../src/shared/hashing/manta-hook-content-hash'
import type { SetupHooksCreateSource } from '../../../../src/shared/worktree/setup-hooks-create-source'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { translate } from '../../i18n/mobile-i18n'
import type { MantaHookTrustPrompt } from '../../components/hook-trust/MantaHookTrustDrawer'
import {
  mantaHookTrustMutationWrite,
  taskUiStateRead,
  taskUiStateWrite
} from '../../tasks/screen-state/mobile-task-runtime-operations'
import { newWorkspaceUiTrustSchema } from './runtime/new-workspace-reply-schema'
import { repoSetupHooksRead } from './mobile-workspace-source-operations'

function approvalsLoadFailed(): string {
  return translate(
    'tasks.workspaceTrustDrawers.loadApprovalsFailed',
    'Could not load current manta.yaml approvals.'
  )
}

export type SetupHookTrust = {
  contentHash: string
  scriptContent: string
}

/** Same-id repos on several hosts keep per-version approvals; an unknown repo list can't rule that out. */
export function usesVersionedMantaHookTrust(
  repos: readonly { id: string }[] | null,
  repoId: string
): boolean {
  return !repos || isMantaHookRepoIdOnSeveralHosts(repos, repoId)
}

export function isMantaHookTrusted(
  trust: PersistedTrustedMantaHooks,
  repos: readonly { id: string }[] | null,
  repoId: string,
  kind: MantaHookTrustKind,
  contentHash: string,
  _options: { sharedFolderArchive?: boolean } = {}
): boolean {
  return (
    (repos !== null && canUseRepoWideTrust(trust, repos, repoId)) ||
    isMantaHookContentApproved(trust, repoId, kind, contentHash)
  )
}

export function wasMantaHookPreviouslyApproved(
  trust: PersistedTrustedMantaHooks,
  repoId: string,
  kind: MantaHookTrustKind
): boolean {
  return Boolean(trust[repoId]?.[kind]?.contentHash)
}

/** Setup may run unless skipped: explicitly, or by inheriting the project's run-by-default policy. */
export function createMayRunSetup(
  decision: 'inherit' | 'run' | 'skip',
  runPolicy: 'ask' | 'run-by-default' | 'skip-by-default' | undefined
): boolean {
  return decision === 'run' || (decision === 'inherit' && runPolicy !== 'skip-by-default')
}

/** Whether a create's setup needs a trust check. One landing in another repo is checked unless skipped, as the selected repo's policy says nothing about it. */
export function createSetupNeedsTrustCheck(args: {
  sameRepo: boolean
  decision: 'inherit' | 'run' | 'skip'
  runPolicy: 'ask' | 'run-by-default' | 'skip-by-default' | undefined
}): boolean {
  return args.sameRepo ? createMayRunSetup(args.decision, args.runPolicy) : args.decision !== 'skip'
}

/** What a create sends once its setup is approved: a hash pins the run to the shown content. */
export type CreateSetupApproval = { approvedSetupHash?: string }

/** Approves a create's setup without asking, or returns a prompt with the setup of the ref it checks out. */
export async function resolveCreateSetupApproval(args: {
  client: RpcClient
  trust: PersistedTrustedMantaHooks
  repos: readonly { id: string }[]
  repo: { id: string; displayName: string }
  createSource: SetupHooksCreateSource
}): Promise<{ approved: CreateSetupApproval } | { ask: MantaHookTrustPrompt }> {
  const repoId = args.repo.id
  if (canUseRepoWideTrust(args.trust, args.repos, repoId)) {
    return { approved: {} }
  }
  // Older hosts ignore createSource and report the project checkout's setup.
  const reply = repoSetupHooksRead.interpret(
    await repoSetupHooksRead.request(args.client, {
      repo: `id:${repoId}`,
      createSource: args.createSource
    })
  )
  const setupTrust = normalizeSetupHookTrust(reply.setupTrust)
  if (!setupTrust) {
    // As desktop: approving no shared setup pins empty content, so setup the created branch adds is re-asked.
    // Hosts that didn't read hooks here (SSH, another host's folder) omit setupConfig and can't recover it.
    return {
      approved:
        reply.setupConfig === undefined ? {} : { approvedSetupHash: EMPTY_MANTA_HOOK_CONTENT_HASH }
    }
  }
  if (isMantaHookContentApproved(args.trust, repoId, 'setup', setupTrust.contentHash)) {
    return { approved: { approvedSetupHash: setupTrust.contentHash } }
  }
  return {
    ask: {
      kind: 'setup',
      repoId,
      repoName: args.repo.displayName,
      scriptContent: setupTrust.scriptContent,
      contentHash: setupTrust.contentHash,
      previouslyApproved: wasMantaHookPreviouslyApproved(args.trust, repoId, 'setup'),
      versionOnly: usesVersionedMantaHookTrust(args.repos, repoId)
    }
  }
}

/** Repo trust runs any content; otherwise the host runs only the shown content. */
export function approvedCreateSetup(
  repos: readonly { id: string }[] | null,
  prompt: Pick<MantaHookTrustPrompt, 'repoId' | 'contentHash'>,
  alwaysTrust: boolean
): CreateSetupApproval {
  return alwaysTrust && !usesVersionedMantaHookTrust(repos, prompt.repoId)
    ? {}
    : { approvedSetupHash: prompt.contentHash }
}

type HookTrustApproval = {
  client: RpcClient
  trust: PersistedTrustedMantaHooks
  repos: readonly { id: string }[] | null
  repoId: string
  contentHash: string
  alwaysTrust: boolean
}

function isMissingAtomicHookTrustMethod(
  error: { code?: string; message?: string } | undefined
): boolean {
  return (
    error?.code === 'method_not_found' ||
    (error?.code === 'forbidden' &&
      Boolean(error.message?.toLowerCase().includes('not available to mobile clients')))
  )
}

/** Run once stores nothing and Always trust stores repo trust; same-id repos also keep this version. */
export async function persistMantaHookTrustApproval(
  args: HookTrustApproval & { kind: MantaHookTrustKind }
): Promise<PersistedTrustedMantaHooks> {
  const versionOnly = usesVersionedMantaHookTrust(args.repos, args.repoId)
  const confirmed = versionOnly
    ? withMantaHookScriptConfirmed(args.trust, args.repoId, args.kind, args.contentHash)
    : args.trust
  const next = args.alwaysTrust ? withMantaHookRepoAlwaysTrusted(confirmed, args.repoId) : confirmed
  if (next === args.trust) {
    return next
  }
  const mutations = [
    ...(versionOnly
      ? [
          {
            action: 'confirm' as const,
            repoId: args.repoId,
            kind: args.kind,
            contentHash: args.contentHash
          }
        ]
      : []),
    ...(args.alwaysTrust ? [{ action: 'alwaysTrust' as const, repoId: args.repoId }] : [])
  ]
  let persisted: PersistedTrustedMantaHooks | null = null
  for (const mutation of mutations) {
    const response = await mantaHookTrustMutationWrite.request(args.client, mutation)
    if (!response.ok && isMissingAtomicHookTrustMethod(response.error)) {
      persisted = null
      break
    }
    const result = mantaHookTrustMutationWrite.interpret(response)
    persisted = newWorkspaceUiTrustSchema.parse(result)?.trustedMantaHooks ?? next
  }
  if (persisted !== null) {
    return persisted
  }
  // Re-read authoritative trust before legacy ui.set fallback so concurrent revocations are not restored.
  const readResponse = await taskUiStateRead.request(args.client, undefined)
  if (!readResponse.ok) {
    throw new Error(readResponse.error?.message || approvalsLoadFailed())
  }
  const rawResult = readResponse.result
  if (
    !rawResult ||
    typeof rawResult !== 'object' ||
    !('ui' in rawResult) ||
    !rawResult.ui ||
    typeof rawResult.ui !== 'object' ||
    Array.isArray(rawResult.ui)
  ) {
    throw new Error(approvalsLoadFailed())
  }
  const rawUi = rawResult.ui
  if (
    'trustedMantaHooks' in rawUi &&
    rawUi.trustedMantaHooks !== undefined &&
    (rawUi.trustedMantaHooks === null ||
      typeof rawUi.trustedMantaHooks !== 'object' ||
      Array.isArray(rawUi.trustedMantaHooks))
  ) {
    throw new Error(approvalsLoadFailed())
  }
  const parsedUi = newWorkspaceUiTrustSchema.parse(rawResult)
  if (!parsedUi) {
    throw new Error(approvalsLoadFailed())
  }
  const latestTrust = parsedUi.trustedMantaHooks ?? {}
  const latestConfirmed = versionOnly
    ? withMantaHookScriptConfirmed(latestTrust, args.repoId, args.kind, args.contentHash)
    : latestTrust
  const latestNext = args.alwaysTrust
    ? withMantaHookRepoAlwaysTrusted(latestConfirmed, args.repoId)
    : latestConfirmed
  if (latestNext !== latestTrust) {
    taskUiStateWrite.interpret(
      await taskUiStateWrite.request(args.client, { trustedMantaHooks: latestNext })
    )
  }
  return latestNext
}

export function persistSetupHookTrustApproval(
  args: HookTrustApproval
): Promise<PersistedTrustedMantaHooks> {
  return persistMantaHookTrustApproval({ ...args, kind: 'setup' })
}

// Hooks may omit setupTrust; validate the pair here while preserving other host fields.
export function normalizeSetupHookTrust(
  setupTrust: { contentHash?: string; scriptContent?: string } | null | undefined
): SetupHookTrust | null {
  const contentHash = setupTrust?.contentHash
  const scriptContent = setupTrust?.scriptContent
  if (!contentHash || !scriptContent) {
    return null
  }
  return { ...setupTrust, contentHash, scriptContent }
}

// New hosts send setupConfig (manta.yaml setup plus defaultTabs commands); older ones only the effective setup script.
export function readRepoHooksSetupCommand(reply: {
  hooks?: { scripts?: { setup?: string } } | null
  setupConfig?: { command: string } | null
}): string | null {
  if (reply.setupConfig !== undefined) {
    return reply.setupConfig?.command.trim() || null
  }
  return reply.hooks?.scripts?.setup?.trim() || null
}
