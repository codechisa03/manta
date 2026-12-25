import { basename } from 'node:path'
import { RuntimeClientError } from '../../runtime/connection/types'

// A packaged launcher and a shared tool process publish MANTA_CLI_COMMAND as their executable's path.
function compatibilityCommand(
  raw: string | undefined
): 'manta' | 'manta-ide' | 'manta-dev' | undefined {
  const name = basename((raw ?? '').trim().replaceAll('\\', '/'))
    .replace(/\.(exe|cmd)$/i, '')
    .toLowerCase()
  return name === 'manta' || name === 'manta-ide' || name === 'manta-dev' ? name : undefined
}

export function resolveCompatibilityCliCommand(): 'manta' | 'manta-ide' | 'manta-dev' {
  return (
    compatibilityCommand(process.env.MANTA_CLI_COMMAND) ??
    (process.platform === 'linux' ? 'manta-ide' : 'manta')
  )
}

export function resolvePackagedWindowsCompatibilityCommand(): 'manta' | 'manta-ide' | undefined {
  if (process.env.MANTA_WINDOWS_PACKAGED_CLI_LAUNCHER !== '1') {
    return undefined
  }
  const command = compatibilityCommand(process.env.MANTA_CLI_COMMAND)
  if (command === 'manta' || command === 'manta-ide') {
    return command
  }
  throw new RuntimeClientError(
    'invalid_argument',
    'The packaged Manta launcher did not provide a valid resume command. No question was created.'
  )
}

export async function flushOrchestrationStdout(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    process.stdout.write('', (error) => {
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    })
  })
}

export function isDevCliInvocation(): boolean {
  return (
    process.env.MANTA_DEV_CLI_INVOCATION === '1' ||
    (process.env.MANTA_USER_DATA_PATH?.includes('manta-dev') ?? false)
  )
}

// Linux desktop installs the app CLI as `manta-ide` (GNOME's screen reader owns `manta`), while
// Manta terminals advertise their shim via MANTA_CLI_COMMAND, dev launchers are `manta-dev`, and
// SSH/headless Node CLIs stay `manta`.
export function resolveInvokedCliCommand(): string {
  if (process.platform !== 'linux') {
    return 'manta'
  }
  const configured = process.env.MANTA_CLI_COMMAND?.trim()
  if (configured) {
    return basename(configured)
  }
  if (isDevCliInvocation()) {
    return 'manta-dev'
  }
  return process.env.ELECTRON_RUN_AS_NODE === '1' ? 'manta-ide' : 'manta'
}

// Command lines only: leaves `name:manta`, paths, `manta://`, `manta-ide` and quoted `manta` names intact.
const CLI_COMMAND_WORD = /(^|[\s`(])manta(?=\s|$)/gm
// Skip whole quoted flag values (e.g. `--environment 'run manta dev'`) so no alternative rewrites inside them.
const NEXT_STEP_CLI_COMMAND_SEGMENT =
  /((?:^|[\s(`])--?[a-zA-Z0-9][-\w]*[=\s](?:'(?:[^']|'\\'')*'|"(?:[^"\\]|\\.)*"))|(^|[`$']\s*|\b(?:Run|run)\s+)manta(?=\s|$)/gm

export function withInvokedCliCommand(text: string): string {
  const command = resolveInvokedCliCommand()
  return command === 'manta'
    ? text
    : text.replace(CLI_COMMAND_WORD, (_match, prefix: string) => `${prefix}${command}`)
}

export function withInvokedCliCommandInNextStep(text: string): string {
  const command = resolveInvokedCliCommand()
  return command === 'manta'
    ? text
    : text.replace(
        NEXT_STEP_CLI_COMMAND_SEGMENT,
        (match, flagValue: string | undefined, prefix: string | undefined) =>
          flagValue !== undefined ? match : `${prefix ?? ''}${command}`
      )
}

export function withInvokedCliCommandInErrorData(data: unknown): unknown {
  if (!data || typeof data !== 'object' || !('nextSteps' in data)) {
    return data
  }
  const rawSteps = (data as { nextSteps?: unknown }).nextSteps
  if (!Array.isArray(rawSteps)) {
    return data
  }
  return {
    ...data,
    nextSteps: rawSteps.map((step) =>
      typeof step === 'string' ? withInvokedCliCommandInNextStep(step) : step
    )
  }
}
