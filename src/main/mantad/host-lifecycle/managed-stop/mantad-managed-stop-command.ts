// Exit 0 means JSON was printed; read its outcome. Exit 64 is invalid input, 1 is failure without exit proof.
import {
  MANTAD_CANCEL_MANAGED_STOP_FLAG,
  MANTAD_COMPLETE_MANAGED_STOP_FLAG,
  MANTAD_MANAGED_STOP_REQUEST_FILE_FLAG,
  MantadManagedStopRequestSchema,
  type MantadManagedStopCancellation,
  type MantadManagedStopCompletion,
  type MantadManagedStopRequest
} from '../../../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'
import { cancelMantadManagedStop } from './mantad-managed-stop-cancellation'
import { readMantadCompletedStopReceipt } from './mantad-completed-stop-receipt'
import { readMantadManagedStopRequest } from './mantad-managed-stop-request'
import { ZodError } from 'zod'
import {
  completeMantadManagedStop,
  type MantadManagedStopCompletionOptions
} from './mantad-managed-stop-completion'

export async function runMantadManagedStopCommand(
  argv: readonly string[],
  options: MantadManagedStopCompletionOptions = {}
): Promise<MantadManagedStopCompletion> {
  const request = parseRequestArgument(argv, MANTAD_COMPLETE_MANAGED_STOP_FLAG)
  const verdict = await completeMantadManagedStop(request, options)
  const retirement =
    verdict === 'exited' && request.retireIdleDaemon
      ? readMantadCompletedStopReceipt(request)?.retirement
      : undefined
  const completion: MantadManagedStopCompletion = {
    ...request,
    kind: 'mantad_managed_stop_completion',
    verdict,
    receiptPersisted: verdict === 'exited',
    ...(retirement ? { retirement } : {})
  }
  process.stdout.write(`${JSON.stringify(completion)}\n`)
  return completion
}

export function runMantadManagedStopCancelCommand(
  argv: readonly string[]
): MantadManagedStopCancellation {
  const request = parseRequestArgument(argv, MANTAD_CANCEL_MANAGED_STOP_FLAG)
  const cancellation: MantadManagedStopCancellation = {
    ...request,
    kind: 'mantad_managed_stop_cancellation',
    outcome: cancelMantadManagedStop(request)
  }
  process.stdout.write(`${JSON.stringify(cancellation)}\n`)
  return cancellation
}

function parseRequestArgument(argv: readonly string[], flag: string): MantadManagedStopRequest {
  if (argv[0] !== flag) {
    throw new Error('mantad_managed_stop_invalid_arguments')
  }
  if (argv[1] === MANTAD_MANAGED_STOP_REQUEST_FILE_FLAG) {
    if (argv.length !== 3 || !argv[2]) {
      throw new Error('mantad_managed_stop_invalid_arguments')
    }
    return readMantadManagedStopRequest(argv[2])
  }
  if (argv.length !== 2 || !argv[1]) {
    throw new Error('mantad_managed_stop_invalid_arguments')
  }
  return MantadManagedStopRequestSchema.parse(JSON.parse(argv[1]))
}

export const MANTAD_MANAGED_STOP_EXIT_VERDICT = 0
export const MANTAD_MANAGED_STOP_EXIT_FAILED = 1
export const MANTAD_MANAGED_STOP_EXIT_USAGE = 64

export async function runMantadManagedStopCommandAndExit(argv: readonly string[]): Promise<void> {
  let code = MANTAD_MANAGED_STOP_EXIT_VERDICT
  try {
    if (argv[0] === MANTAD_CANCEL_MANAGED_STOP_FLAG) {
      runMantadManagedStopCancelCommand(argv)
    } else {
      await runMantadManagedStopCommand(argv)
    }
  } catch (error) {
    console.error('mantad: managed stop failed:', error)
    code =
      error instanceof ZodError ||
      error instanceof SyntaxError ||
      (error instanceof Error && error.message === 'mantad_managed_stop_invalid_arguments')
        ? MANTAD_MANAGED_STOP_EXIT_USAGE
        : MANTAD_MANAGED_STOP_EXIT_FAILED
  }
  // Drain stdout before exit: callers read the result to EOF.
  process.stdout.write('', () => process.exit(code))
}
