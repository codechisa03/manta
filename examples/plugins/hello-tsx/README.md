# Hello TSX

A components panel written in TSX with no build step and no `dist/` folder. Manta transpiles
`src/*.tsx` and `src/*.ts` when the panel loads (types stripped, JSX compiled for `manta`, relative
imports such as `./todos` resolved to their files).

```sh
manta plugin dev load .   # also writes .manta/types, the typings tsconfig.json extends
npx tsc -p .             # optional type check
manta plugin check .      # renders the panel once and reports errors with file:line
```

Import only `manta` and relative files: there is no bundler, so `import 'react'` fails with an
error naming the file and the import.

It shows the components API: keyed atoms persisted per plugin (`src/todos.ts`), `derived`
values, `setup(ctx)` subscribing to the typed `on('theme')` event, and `ui.has` feature
detection.
