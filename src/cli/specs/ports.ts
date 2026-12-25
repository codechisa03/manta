import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const PORTS_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['ports'],
    summary: 'List the listening ports Manta detected for a workspace',
    rootHelp: { section: 'Worktrees' },
    usage: 'manta ports [--worktree <selector>] [--all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'all'],
    notes: [
      'Defaults to the Manta workspace that contains the current directory.',
      'Scans the host the workspace runs on and lists the ports Manta tied to it, by process working directory (match=cwd) or command line (match=command).',
      '--all lists every listener found on that host, including other workspaces and processes Manta could not tie to one. A native folder workspace needs --all, because Manta does not tie ports to folders.',
      'url is the address the dev server printed in an Manta terminal; it is missing when Manta did not see one.',
      'JSON rows have port, connectHost, protocol and kind (workspace, container or external), and pid and processName when Manta knows them. Only workspace rows have owner, whose confidence is cwd or command, and advertisedUrl, the url above.',
      'When unavailableReason is set, the host could not be scanned; that does not mean nothing is listening. SSH workspaces opened directly from this app report it for now, while a workspace on a managed Manta server is scanned there.'
    ],
    examples: [
      'manta ports',
      'manta ports --worktree branch:feature/login --json',
      'manta ports --all',
      "manta ports --json | jq -r '.result.ports[0].advertisedUrl'"
    ]
  }
]
