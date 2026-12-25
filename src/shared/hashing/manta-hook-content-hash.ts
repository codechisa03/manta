import { sha256 } from './sha256'

/** An manta.yaml script's trust hash: SHA-256 hex of its trimmed text, as hosts compute it. */
export function hashMantaHookContent(content: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(content.trim())))
}

/** Pins "no shared setup": a create carrying it skips any setup the created branch adds. */
export const EMPTY_MANTA_HOOK_CONTENT_HASH = hashMantaHookContent('')

export function bytesToHex(view: Uint8Array): string {
  let hex = ''
  for (const byte of view) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}
