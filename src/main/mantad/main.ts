import {
  claimHostMallocTunables,
  dropInheritedMantaIdentityEnv,
  withHostProcessBootstrap
} from '../ipc/pty/host-env/host-process-bootstrap'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'
import {
  MANTAD_VERSION,
  MANTAD_VERSION_FILENAME
} from '../../shared/remote-runtime/mantad-distribution/mantad-artifacts'
import { installSiblingDir } from '../../shared/runtime/install-sibling-require'
import { main } from './serve-startup/mantad-command-startup'
import { resolveMantadExitCode } from './serve-startup/mantad-exit-code'
import { reserveServeStdoutForReadiness } from '../server/serve-stdout-boundary'
import {
  evaluateMantadNativePreflightReport,
  runMantadNativePreflightVerdict
} from './native-runtime/mantad-native-preflight'
import {
  MANTAD_PROFILE_PREFLIGHT_FLAG,
  MANTAD_STARTUP_PREFLIGHT_FLAG
} from '../../shared/remote-runtime/mantad-distribution/mantad-profile-preflight'
import { onNodePtyLoadFailure } from '../providers/pty/node-pty-load-failure'
import {
  confirmBundledMantadStartupQualified,
  discardBundledMantadStartupQualification,
  forgetBundledMantadStartupQualification,
  preflightBundledMantadStartup,
  runMantadProfilePreflight
} from './runtime-launch/mantad-profile-preflight'
import { assertMantadServerRuntime } from './runtime-launch/mantad-bundled-runtime'
import {
  formatMantadNativePreflightReport,
  MANTAD_NATIVE_PREFLIGHT_FLAG
} from '../../shared/remote-runtime/mantad-distribution/mantad-native-preflight-report'
import {
  MANTAD_CANCEL_MANAGED_STOP_FLAG,
  MANTAD_COMPLETE_MANAGED_STOP_FLAG
} from '../../shared/remote-runtime/mantad-lifecycle/mantad-stop-request'
import {
  MANTAD_WINDOWS_BREAKAWAY_CONTRACT,
  WINDOWS_BREAKAWAY_LAUNCH_FLAG
} from '../../shared/remote-runtime/mantad-lifecycle/windows-breakaway-launch'
import { runWindowsBreakawayLaunchIfRequested } from './runtime-launch/windows-breakaway-launcher'
import { parseArgs } from './serve-startup/mantad-command-arguments'
import { MANTAD_RECLAIM_STALE_LOCK_FLAG } from '../../shared/remote-runtime/mantad-lifecycle/mantad-stale-lock-reclaim'
import { installFatalSignalListenerGuard } from '../crash-reporting/fatal-signal-listener-guard'
import { probeRustPtyHostReadiness } from '../pty/rust-pty-host/rust-pty-binary-path'
import { startIdleMallocTrim } from '../memory/idle-malloc-trim'
import { MANTAD_STARTUP_FAILURE_PREFIX } from '../../shared/remote-runtime/mantad-lifecycle/mantad-startup-failure'

function bootstrapMantadHostProcess(): void {
  // Claim malloc tunables and clear inherited pane/agent identity before any mode can spawn.
  withHostProcessBootstrap('mantad-main', (host) => {
    claimHostMallocTunables(host)
    dropInheritedMantaIdentityEnv(host)
  })
}

// A fatal V8 trap must crash, never spin on a JS fault-signal listener.
installFatalSignalListenerGuard()
bootstrapMantadHostProcess()

function failStartup(error: unknown): void {
  console.error(MANTAD_STARTUP_FAILURE_PREFIX, error)
  // Distinguish configuration refusals so supervisors cannot restart-spin on them.
  process.exit(resolveMantadExitCode(error))
}

// A resolved plain-Node module graph proves the build guard; skip probes, ports and data-root locks.
if (process.argv.includes('--mantad-smoke-load-check')) {
  // Activation loads lazily at startup; load it here so the guard still covers its graph.
  void import('../backend/core-runtime-activation').then(() => process.exit(0), failStartup)
} else if (process.argv[2] === '--mantad-structured-provider-load-check') {
  // One-shot launch and stop commands must skip server startup and preflights.
  void import('./native-runtime/mantad-structured-provider-smoke')
    .then(({ smokeLoadMantadStructuredProviders }) => smokeLoadMantadStructuredProviders())
    .then(() => process.exit(0))
    .catch(failStartup)
} else if (process.argv[2] === WINDOWS_BREAKAWAY_LAUNCH_FLAG) {
  runWindowsBreakawayLaunchIfRequested(MANTAD_WINDOWS_BREAKAWAY_CONTRACT, process.argv)
} else if (
  process.argv[2] === MANTAD_COMPLETE_MANAGED_STOP_FLAG ||
  process.argv[2] === MANTAD_CANCEL_MANAGED_STOP_FLAG
) {
  void import('./host-lifecycle/managed-stop/mantad-managed-stop-command').then(
    ({ runMantadManagedStopCommandAndExit }) =>
      runMantadManagedStopCommandAndExit(process.argv.slice(2))
  )
} else if (process.argv[2] === MANTAD_RECLAIM_STALE_LOCK_FLAG) {
  void import('./instance-lock/mantad-stale-lock-reclaim').then(
    ({ runMantadStaleLockReclaimCommandAndExit }) =>
      runMantadStaleLockReclaimCommandAndExit(process.argv.slice(2))
  )
} else {
  startMantadProcess()
}

async function readMantadCliVersion(): Promise<string> {
  try {
    const raw = (
      await readFile(join(installSiblingDir(dirname(__filename)), MANTAD_VERSION_FILENAME), 'utf8')
    ).trim()
    if (raw) {
      return raw
    }
  } catch {
    // Fall back to the compiled version constant when `.version` is absent (dev runs).
  }
  return MANTAD_VERSION
}

function startMantadProcess(): void {
  try {
    const argv = process.argv.slice(2)
    if ((argv.includes('--version') || argv.includes('-v')) && parseArgs(argv).version) {
      void readMantadCliVersion().then((version) => {
        process.stdout.write(`${version}\n`)
        process.exit(0)
      }, failStartup)
      return
    }
    if ((argv.includes('--help') || argv.includes('-h')) && parseArgs(argv).help) {
      void main(argv).catch(failStartup)
      return
    }
    assertMantadServerRuntime()
    const flag = process.argv[2]
    if (flag === MANTAD_NATIVE_PREFLIGHT_FLAG && process.argv.length === 3) {
      void evaluateMantadNativePreflightReport()
        .then(({ status, reason }) => {
          const report = formatMantadNativePreflightReport(status, reason)
          process.stdout.write(`${report}\n`, () => process.exit(0))
        })
        .catch(failStartup)
    } else if (
      (flag === MANTAD_STARTUP_PREFLIGHT_FLAG && process.argv.length === 4) ||
      (flag === MANTAD_PROFILE_PREFLIGHT_FLAG &&
        (process.argv.length === 4 || process.argv.length === 5))
    ) {
      void runMantadProfilePreflight(process.argv[3], {
        nativeFeatures: flag === MANTAD_PROFILE_PREFLIGHT_FLAG,
        servedUserDataPath: process.argv[4]
      })
        // The owner reads EOF; lingering native handles must not keep this probe alive.
        .then(() => process.stdout.write('', () => process.exit(0)))
        .catch(failStartup)
    } else {
      // Stdout is the readiness API; send incidental diagnostics to stderr.
      reserveServeStdoutForReadiness()
      void preflightBundledMantadStartup()
        .then(async (qualified) => {
          onNodePtyLoadFailure(() => void discardBundledMantadStartupQualification())
          // Probe before deferred node-pty loading can crash this process; skip when a slot already
          // qualified on this unchanged host or the Rust manta-terminal-host binary passes its probe.
          const rustPtyHost = qualified ? 'ready' : await probeRustPtyHostReadiness()
          if (
            runMantadNativePreflightVerdict({ qualified: rustPtyHost === 'ready', rustPtyHost }) !==
            'ok'
          ) {
            forgetBundledMantadStartupQualification()
          }
          return main()
        })
        .then(confirmBundledMantadStartupQualified)
        .then(startIdleMallocTrim)
        .catch(failStartup)
    }
  } catch (error) {
    failStartup(error)
  }
}
