import { mkdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function mantaUserDir(): string {
  return join(homedir(), '.manta')
}

export async function ensureMantaUserDir(): Promise<void> {
  const dir = mantaUserDir()
  try {
    await stat(dir)
  } catch {
    await mkdir(dir, { recursive: true })
  }
}
