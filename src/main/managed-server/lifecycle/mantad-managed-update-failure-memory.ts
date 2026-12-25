// Remember failures only for this session so restarting retries once.
export type MantadUpdateFailureHost = { kind: 'ssh' | 'wsl'; id: string }

export type MantadUpdateFailure = { code: string; reason: string }

const failedThisLaunch = new Map<string, MantadUpdateFailure>()

function key(host: MantadUpdateFailureHost): string {
  return `${host.kind}:${host.id}`
}

export function recordMantadUpdateFailedThisLaunch(
  host: MantadUpdateFailureHost,
  failure: MantadUpdateFailure
): void {
  failedThisLaunch.set(key(host), failure)
}

export function mantadUpdateFailureThisLaunch(
  host: MantadUpdateFailureHost
): MantadUpdateFailure | null {
  return failedThisLaunch.get(key(host)) ?? null
}

export function mantadUpdateFailedThisLaunch(host: MantadUpdateFailureHost): boolean {
  return failedThisLaunch.has(key(host))
}

export function clearMantadUpdateFailedThisLaunch(host: MantadUpdateFailureHost): void {
  failedThisLaunch.delete(key(host))
}
