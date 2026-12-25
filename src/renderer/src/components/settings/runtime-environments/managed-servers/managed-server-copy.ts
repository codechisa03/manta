import {
  MANTAD_UPDATE_CHATS_RUNNING_CODE,
  MANTAD_UPDATE_CHATS_UNCOUNTED_CODE,
  MANTAD_UPDATE_LEGACY_CHATS_CODE,
  type MantadManagedPendingMigrationRow,
  type MantadManagedRuntimeStatus
} from '../../../../../../shared/remote-runtime/mantad-lifecycle/mantad-managed-runtime'
import { countMantadTerminals } from '../../../../../../shared/remote-runtime/mantad-lifecycle/mantad-terminal-census'
import type { MantadMigrationBlocker } from '../../../../../../shared/mantad-migration/mantad-migration-preflight'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  MANTAD_HOST_NEWER_DEFERRAL_CODE,
  MANTAD_UPDATE_WSL_MOVE_RUNNING_CODE
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { dependencyKindLabel } from './managed-server-dependency-kinds'

export function migrationPhaseLabel(
  phase: MantadManagedPendingMigrationRow['phase'],
  t: Translate = translate
): string {
  switch (phase) {
    case 'source-fenced':
      return t('auto.components.settings.managedServers.phase.fenced', 'Host locked')
    case 'destination-staged':
      return t('auto.components.settings.managedServers.phase.staged', 'Copy staged')
    case 'destination-committed':
      return t('auto.components.settings.managedServers.phase.committed', 'Copy committed')
    case 'source-retired':
      return t('auto.components.settings.managedServers.phase.retired', 'Finished')
  }
}

export function recoveryLabel(
  recovery: NonNullable<MantadManagedRuntimeStatus['recovery']>,
  t: Translate = translate
): string {
  switch (recovery.operation) {
    case 'activate':
      return t(
        'auto.components.settings.managedServers.recovery.activate',
        'An update was interrupted'
      )
    case 'rollback':
      return t(
        'auto.components.settings.managedServers.recovery.rollback',
        'A rollback was interrupted'
      )
    case 'decommission':
      return t(
        'auto.components.settings.managedServers.recovery.decommission',
        'A stop was interrupted'
      )
  }
}

/** `null` counts are unknown, never zero: the server did not answer. */
export function terminalCensusLabel(
  terminals: MantadManagedRuntimeStatus['terminals'],
  t: Translate = translate
): string {
  const count = countMantadTerminals(terminals)
  if (count === null) {
    return t(
      'auto.components.settings.managedServers.terminals.unknown',
      'Running terminals: unknown'
    )
  }
  return t(
    'auto.components.settings.managedServers.terminals.count',
    'Running terminals: {{count}}',
    { count }
  )
}

/** Copy for Update anyway; it states only what the forced update was verified to keep. */
export function forceUpdateMessage(
  t: Translate = translate,
  held: { uncounted?: true; legacyChatHandoff?: true; liveTerminals?: number } = {}
): string {
  if (held.legacyChatHandoff) {
    return t(
      'auto.components.settings.managedServers.row.forceUpdateLegacyChats',
      'Current chats and terminals can keep running. This older server could interrupt messages sent during the update. Wait until it finishes to send more.'
    )
  }
  if (held.uncounted) {
    return uncountedForceUpdateMessage(t)
  }
  if (held.liveTerminals !== undefined) {
    return t('localBuild.liveTerminals', '{{count}} live terminals will reconnect after restart.', {
      count: held.liveTerminals,
      defaultValue_one: '{{count}} live terminal will reconnect after restart.'
    })
  }
  return t(
    'auto.components.settings.managedServers.row.forceUpdate',
    'Terminals keep running and reconnect after the server restarts.'
  )
}

/** Copy for forcing past a terminal count nobody answered: in-process terminals end with the restart. */
export function uncountedForceUpdateMessage(t: Translate = translate): string {
  return t(
    'auto.components.settings.managedServers.row.forceUpdateUncounted',
    'Manta couldn’t count the terminals on this host. The update goes ahead only if no terminal daemon is running there, and any terminals Manta’s server runs itself will end.'
  )
}

export function conversionBlockerLabel(blocker: MantadMigrationBlocker): string {
  switch (blocker.code) {
    case 'mantad_migration_target_not_found':
      return translate(
        'auto.components.settings.managedServers.blocker.notFound',
        'The SSH host is gone.'
      )
    case 'mantad_migration_target_owned':
    case 'mantad_migration_owner_unrecorded':
      return translate(
        'auto.components.settings.managedServers.blocker.owned',
        'Manta already runs on this SSH host.'
      )
    case 'mantad_migration_direct_ssh_repositories':
    case 'mantad_migration_direct_ssh_folder_workspaces':
      return translate(
        'auto.components.settings.managedServers.blocker.catalog',
        'Projects on this host cannot move yet.'
      )
    case 'mantad_migration_direct_ssh_terminal_leases':
      return translate(
        'auto.components.settings.managedServers.blocker.terminals',
        'Terminals on this host are still running ({{count}}). Close them first.',
        { count: blocker.terminalLeases.length }
      )
    case 'mantad_migration_saved_port_forwards':
      return translate(
        'auto.components.settings.managedServers.blocker.portForwards',
        'Saved port forwards stay with the SSH host.'
      )
    case 'mantad_migration_dependent_state':
      return translate(
        'auto.components.settings.managedServers.blocker.dependents',
        'State that cannot move yet: {{kinds}}.',
        {
          kinds: blocker.dependencies
            .map((dependency) => `${dependencyKindLabel(dependency.kind)} (${dependency.count})`)
            .join(', ')
        }
      )
    case 'mantad_migration_dependency_unverifiable':
      return translate(
        'auto.components.settings.managedServers.blocker.unverifiable',
        'Manta could not read its saved {{sources}}, so it cannot tell what would move.',
        { sources: blocker.sources.map(dependencyKindLabel).join(', ') }
      )
  }
}

// Main's refusal codes, grouped by what the user does next; its English `reason` never reaches UI.
const LIVE_TERMINAL_CODES = new Set([
  'mantad_initial_runtime_live',
  'mantad_update_strands_live_terminals',
  'mantad_update_terminals_running',
  'mantad_update_ends_in_process_terminals',
  'mantad_rollback_orphans_live_terminals',
  'mantad_rollback_strands_live_terminals',
  'mantad_recovery_orphans_live_terminals',
  'mantad_stop_still_running'
])
const UNVERIFIABLE_CODES = new Set([
  'mantad_initial_runtime_unverifiable',
  'mantad_update_terminal_census_unavailable',
  'mantad_update_daemon_protocol_unverifiable',
  'mantad_incumbent_identity_unverifiable',
  'mantad_candidate_preflight_unanswered',
  'mantad_rollback_active_identity_unverifiable',
  'mantad_rollback_census_unavailable',
  'mantad_rollback_daemon_protocol_unverifiable',
  'mantad_rollback_snapshot_unverifiable',
  'mantad_recovery_census_required',
  'mantad_recovery_unverifiable',
  'mantad_stop_cancel_unverifiable'
])
const MIGRATION_CODES = new Set([
  'mantad_rollback_migration_in_progress',
  'mantad_rollback_crosses_migration'
])

export function managedServerOutcomeLabel(
  result: {
    outcome: string
    code?: string
    verdict?: string
    firstBlockingChatTitle?: string
  },
  t: Translate = translate
): string {
  const code = result.code ?? ''
  if (code === 'mantad_stop_active_environment') {
    return t(
      'auto.components.settings.managedServers.outcome.defaultServerRowMenu',
      'Not done: this server is the default host for new projects. Change the default from a server’s ⋯ menu before stopping it.'
    )
  }
  // Checked before verdicts: Stop reports a held host as unverifiable.
  if (code === 'mantad_activation_recovery_required') {
    return t(
      'auto.components.settings.managedServers.outcome.recoveryRequired',
      'Not done: an interrupted update or stop holds this host. Use Recover or Cancel stop if Manta offers it, then try again.'
    )
  }
  if (code === 'mantad_snapshot_space_insufficient') {
    return t(
      'auto.components.settings.managedServers.outcome.snapshotSpace',
      'Not done: this host has no room for the copy Manta takes before updating. Free space on the host, then try again.'
    )
  }
  if (code === 'mantad_activation_policy_refused') {
    return t(
      'auto.components.settings.managedServers.outcome.policyRefused',
      'Not done: Manta won’t activate this build on this host. Check the host and update again, or update Manta first if a newer Manta last ran it.'
    )
  }
  if (code === MANTAD_HOST_NEWER_DEFERRAL_CODE) {
    return t(
      'auto.components.settings.managedServers.outcome.hostNewer',
      'Not done: a newer Manta last ran this host’s server. Update Manta, then try again.'
    )
  }
  if (code === 'mantad_candidate_preflight_failed') {
    return t(
      'auto.components.settings.managedServers.outcome.preflightFailed',
      'Not done: the new Manta server failed its startup check on this host, so Manta left the host as it was.'
    )
  }
  if (code === MANTAD_UPDATE_LEGACY_CHATS_CODE) {
    return forceUpdateMessage(t, { legacyChatHandoff: true })
  }
  if (code === MANTAD_UPDATE_CHATS_RUNNING_CODE) {
    const title = result.firstBlockingChatTitle?.trim()
    if (title) {
      return t(
        'auto.components.settings.managedServers.outcome.chatInterrupted',
        'Updating could interrupt “{{title}}”. Retry when the chat is idle. Older servers may need the agent to stop first.',
        { title }
      )
    }
    return t(
      'auto.components.settings.managedServers.outcome.chatsRunning',
      'Updating restarts the server and could interrupt a chat. Try again when agents finish. Older servers may count idle chats too.'
    )
  }
  if (code === MANTAD_UPDATE_CHATS_UNCOUNTED_CODE) {
    return t(
      'auto.components.settings.managedServers.outcome.chatsUncounted',
      'Manta couldn’t tell whether a restart would interrupt a chat. Try updating again when this host is idle.'
    )
  }
  if (result.verdict === 'live' || LIVE_TERMINAL_CODES.has(code)) {
    return t(
      'auto.components.settings.managedServers.outcome.live',
      'Not done: terminals or kept chats on this server are still active. Close them and try again.'
    )
  }
  if (result.verdict === 'unverifiable' || UNVERIFIABLE_CODES.has(code)) {
    return t(
      'auto.components.settings.managedServers.outcome.unverifiable',
      'Not done: Manta couldn’t confirm what is running on this server. Try again when the host is reachable.'
    )
  }
  if (code === MANTAD_UPDATE_WSL_MOVE_RUNNING_CODE) {
    return t(
      'auto.components.settings.managedServers.outcome.wslMoveRunning',
      'Not done: a project is moving onto this server. Manta updates it once the move finishes.'
    )
  }
  if (MIGRATION_CODES.has(code)) {
    return t(
      'auto.components.settings.managedServers.outcome.migration',
      'Not done: a move onto this server is unfinished. Resume it first.'
    )
  }
  if (code === 'mantad_outgoing_stop_incomplete') {
    return t(
      'auto.components.settings.managedServers.outcome.stopIncomplete',
      'Not done: Manta couldn’t confirm the current server exited, so it did not start the update. Check mantad.log in the server’s install folder under ~/.manta-remote on the host before trying again.'
    )
  }
  if (code === 'mantad_rollback_stop_incomplete') {
    return t(
      'auto.components.settings.managedServers.outcome.rollbackStopIncomplete',
      'Not done: Manta couldn’t confirm the current server exited, so it did not roll back. Check mantad.log in the server’s install folder under ~/.manta-remote on the host before trying again.'
    )
  }
  if (result.outcome === 'deferred' || result.outcome === 'pending') {
    return t(
      'auto.components.settings.managedServers.outcome.deferred',
      'Not done yet: the server isn’t ready for this. Try again later.'
    )
  }
  return t(
    'auto.components.settings.managedServers.outcome.failed',
    'Manta couldn’t finish this on the server. Try again.'
  )
}
