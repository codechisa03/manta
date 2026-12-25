let listener: (environmentId: string) => void | Promise<void> = () => {}

export function setManagedMantadPairingRepairedListener(
  next: (environmentId: string) => void | Promise<void>
): void {
  listener = next
}

export function notifyManagedMantadPairingRepaired(environmentId: string): void | Promise<void> {
  return listener(environmentId)
}
