# ts-why-slow

Find the slowest TypeScript types from `tsc --generateTrace` output.

## Why
`tsc --generateTrace` gives low-level JSON events. This project converts those events into actionable insights:
- top slow types
- source location hints
- optimization suggestions
- type id to readable type name mapping via `types.json`

## Install

```bash
npm i -D ts-why-slow
```

## Usage

```bash
tsc --generateTrace ./trace-output
npx ts-why-slow ./trace-output
```

Example output:

```text
🐢 Top slow types in your project:

  1. UserWithPermissions (types/user.ts:42)     — 4,823ms  ████████████
  2. DeepPartial<AppConfig> (lib/config.ts:11)  — 2,100ms  █████
  3. RouterOutput (trpc/router.ts:88)           — 1,847ms  ████

💡 Suggestions:
  - UserWithPermissions: consider breaking up the intersection type
  - DeepPartial<AppConfig>: this recursive type is known to be slow, use a bounded version
```

## CLI options

- `--top <n>`: show top N records (default 10)
- `--min-ms <n>`: ignore records below threshold in ms (default 1)
- `--format <table|json>`: output mode (default table)
- `--no-color`: disable color

## Development

```bash
npm run lint
npm test
npm run build
```

## Limitations

- Trace schema can vary by TypeScript version.
- Some events still do not expose direct type names, even with `types.json` mapping.
- Some events do not carry exact source positions.
- Suggestions are heuristic and should be validated with profiling changes.
