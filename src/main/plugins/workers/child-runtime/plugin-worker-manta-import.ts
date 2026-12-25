// No `node:module` import here: `manta plugin test` loads this on Node 20.6, which has no registerHooks.

export const isMantaSpecifier = (specifier: string): boolean =>
  specifier === 'manta' || specifier.startsWith('manta/')

/** Why a worker cannot import `manta` at run time; `manta plugin test` says the same. */
export function pluginWorkerMantaImportMessage(specifier: string): string {
  return `cannot import "${specifier}" at run time: it only provides types. Write \`import type { MantaWorkerApi } from 'manta/worker'\` and use the \`manta\` object passed to activate(manta).`
}
