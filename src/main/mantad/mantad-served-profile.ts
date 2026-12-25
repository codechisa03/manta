// The Manta profile this mantad opened at startup, which it serves for the process's life.

let served: string | null = null

export function recordMantadServedProfile(profileId: string): void {
  served = profileId
}

/** Null before a profile opens: nothing is served yet. */
export function mantadServedProfileId(): string | null {
  return served
}
