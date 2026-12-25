import type { CommandSpec } from '../discovery/command-spec'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import { PLUGIN_TEMPLATE_NAMES } from '../plugins/authoring/plugin-template-names'

const TEMPLATES = PLUGIN_TEMPLATE_NAMES.join('|')

export const EXIT_CODES_NOTE =
  'Exit codes: 0 ok, 1 error, 2 the plugin is invalid (plugin_invalid), 3 approval is needed (approval_required or approval_stale).'

export const PLUGIN_AUTHORING_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['plugin', 'create'],
    summary: 'Scaffold a new Manta plugin from a template',
    rootHelp: { section: 'Plugins', order: -1, summary: 'Scaffold a plugin from a template' },
    usage: `manta plugin create <dir> --template <${TEMPLATES}> [--publisher <name>] [--id <id>] [--name <display name>] [--json]`,
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'dir', 'template', 'publisher', 'id', 'name'],
    positionalArgs: ['dir'],
    notes: [
      'Writes into a new or empty folder (a .git folder is allowed) and never overwrites; it runs no Git, package install or plugin code.',
      'theme, terminal-theme, icon-theme, syntax and language-pack are content only: loading them never needs approval.',
      'editor and panel run code in a sandboxed frame: loading them prints the access they ask for and needs --approve.',
      'components is a panel written in TSX with Manta components and no build step; it also writes the editor typings to .manta/types (see `manta plugin types`).',
      'worker-panel is a components panel plus its own TypeScript worker (`main`): requests, posts and storage typed by one src/protocol.ts, with panel and worker tests for `manta plugin test`. It needs --approve to load.',
      'hook is a worker-only guard on `terminal.send` that refuses dangerous commands and fails closed (`onError: "deny"`), with a test for `manta plugin test`. It needs --approve to load.',
      'The id defaults to the folder name. Leave out --publisher: Manta names the publisher after the repository owner (or `local` for a folder). Pass it only to support Manta older than 1.4.246, and then it must be that owner.',
      'Runs on the machine that runs this command; it does not reach the Manta app.',
      EXIT_CODES_NOTE
    ],
    examples: [
      'manta plugin create ./dusk-theme --template theme --publisher acme',
      'manta plugin create ./notes-editor --template editor --name "Notes" --json',
      'manta plugin create ./todo-panel --template components',
      'manta plugin create ./counter --template worker-panel',
      'manta plugin create ./guard --template hook'
    ]
  },
  {
    path: ['plugin', 'types'],
    summary: 'Write the TypeScript typings for Manta plugins into a plugin folder',
    rootHelp: {
      section: 'Plugins',
      order: -1,
      summary: 'Write TypeScript typings into a plugin folder'
    },
    usage: 'manta plugin types <dir> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'dir'],
    positionalArgs: ['dir'],
    notes: [
      'Writes .manta/types/manta/index.d.ts and .manta/types/tsconfig.json; extend it from the plugin tsconfig (`"extends": "./.manta/types/tsconfig.json"`). `.manta/` ignores itself in Git, and Manta skips it when loading a development folder.',
      'The typings match the Manta this CLI belongs to. `manta plugin dev load` rewrites them for folders that use TypeScript or components panels.',
      'Runs on the machine that runs this command; it does not reach the Manta app.',
      EXIT_CODES_NOTE
    ],
    examples: ['manta plugin types .']
  },
  {
    path: ['plugin', 'test'],
    summary: "Run a plugin's own tests on this machine, unsandboxed: only for code you trust",
    rootHelp: { section: 'Plugins', summary: "Run a plugin's tests on this machine, unsandboxed" },
    usage: 'manta plugin test [dir] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'dir'],
    positionalArgs: ['dir'],
    notes: [
      "Not sandboxed: this runs the plugin's code and tests on this machine with your user's full access, outside Manta's plugin sandbox. Run it only on code you trust.",
      'Runs every *.test.ts(x) (also .mts, .js, .jsx, .mjs) under the folder, skipping node_modules, .manta, dist and dot-folders. The folder defaults to the current one.',
      "Uses Node's built-in test runner (node:test), or the plugin's own vitest when it has one in node_modules. No config: `manta` and `manta/testing` resolve to the files this Manta ships, and sources are transpiled and imported exactly as Manta loads them.",
      'Runs on the `node` on PATH when it is 20.6 or newer, else on the Node built into Manta, so no Node install is needed. It does not reach the Manta app.',
      "Exit code: the runner's (0 when every test passes). With --json the runner output goes to stderr and one result object to stdout."
    ],
    examples: ['manta plugin test .', 'manta plugin test ./todo-panel --json']
  },
  {
    path: ['plugin', 'check'],
    summary:
      'Validate a plugin, render each components panel once on this machine (unsandboxed: only for code you trust), and statically check each custom editor',
    rootHelp: {
      section: 'Plugins',
      summary: 'Validate, then render each panel on this machine, unsandboxed'
    },
    usage: 'manta plugin check [dir] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'dir'],
    positionalArgs: ['dir'],
    notes: [
      "Not sandboxed: this runs the plugin's code on this machine with your user's full access, outside Manta's plugin sandbox. Check only code you trust.",
      'Validates like `manta plugin validate`, then mounts each `ui: "components"` panel in Node against a stand-in host with the capabilities the manifest declares, and reports runtime errors (with file:line), layouts Manta would refuse, and props it would drop.',
      'Runs on the `node` on PATH when it is 20.6 or newer, else on the Node built into Manta. It does not reach the Manta app.',
      'Exit codes: 0 ok, 1 a panel failed to render or an editor failed its static check (plugin_check_failed), 2 the plugin is invalid (plugin_invalid).'
    ],
    examples: ['manta plugin check .', 'manta plugin check ./todo-panel --json']
  },
  {
    path: ['plugin', 'validate'],
    summary: 'Check a plugin folder, manifest or catalog the way Manta will load it',
    rootHelp: {
      section: 'Plugins',
      order: -1,
      summary: 'Check a plugin folder, manifest or catalog'
    },
    usage: 'manta plugin validate <dir|manta-plugin.json|manta-catalog.json> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'path'],
    positionalArgs: ['path'],
    notes: [
      'Runs the strict checks of `pnpm validate:plugin`: manifest, limits, execution profile, every theme, icon, syntax and translation file, and every file the manifest names.',
      'Offline; never runs plugin code. The result says whether loading needs --approve and what it would grant.',
      EXIT_CODES_NOTE
    ],
    examples: ['manta plugin validate .', 'manta plugin validate ./dusk-theme --json']
  },
  {
    path: ['plugin', 'inspect'],
    summary: 'Show what a plugin folder contributes, the access it asks for, and its content hash',
    rootHelp: {
      section: 'Plugins',
      order: -1,
      summary: 'Show what a plugin would get and its content hash'
    },
    usage: 'manta plugin inspect <dir> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'path'],
    positionalArgs: ['path'],
    notes: [
      'Validates like `manta plugin validate`, then hashes the files the way install does.',
      'Use it to show your user exactly what a plugin would be allowed to do before loading it.',
      EXIT_CODES_NOTE
    ],
    examples: ['manta plugin inspect ./notes-editor --json']
  },
  {
    path: ['plugin', 'release-entry'],
    summary: "Print the catalog release entry for a plugin folder's committed HEAD",
    rootHelp: {
      section: 'Plugins',
      order: -1,
      summary: 'Print the catalog release entry for HEAD'
    },
    usage: 'manta plugin release-entry <dir> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'path'],
    positionalArgs: ['path'],
    notes: [
      'Validates like `manta plugin validate`, then hashes the files of HEAD (not the working tree) the way install does, and prints the `releases` entry to paste into manta-catalog.json, plus the `source.path` when the plugin is a subdirectory of its repository.',
      'Offline; runs only local read-only Git and never runs plugin code. Uncommitted changes are left out, with a note.',
      'Fails with plugin_invalid when the folder is invalid, and with invalid_argument when it is not committed in a Git repository or HEAD has no installable release.',
      EXIT_CODES_NOTE
    ],
    examples: ['manta plugin release-entry .', 'manta plugin release-entry ./gleam-syntax --json']
  }
]
