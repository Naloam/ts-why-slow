# ts-why-slow

Find the slowest TypeScript types from `tsc --generateTrace` output.

中文文档: [README.zh-CN.md](README.zh-CN.md)

## Why
`tsc --generateTrace` gives low-level JSON events. This project converts those events into actionable insights:
- top slow types
- source location hints (compiler-compatible UTF-8 and BOM-marked UTF-8/UTF-16 sources)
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
npx ts-why-slow ./trace-output --top 20 --min-ms 5
npx ts-why-slow ./trace-output --format json > slow-types.json
npx ts-why-slow ./trace-output --format md --output ./slow-types-report.md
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

For project references, run `tsc -b --generateTrace ./trace-output`. The CLI pairs each numbered trace with its own type map before combining timings.

## CLI options

- `--top <n>`: show top N records (default 10)
- `--min-ms <n>`: ignore types whose total duration is below the threshold in ms (default 1)
- `--format <table|json|md>`: output mode (default table)
- `--output <file>`: write report to file without overwriting trace inputs or source files read for line inference; reserved compiler artifact names in the trace directory and dangling output symlinks are rejected
- `--no-color`: disable color

## Performance Tips

- Start with `--top 20 --min-ms 5` to focus on high-signal slow types.
- Use `--format json` in CI and compare results over time.
- Prioritize entries with both high `Share` and high `Hits`.

## Development

```bash
npm run lint
npm test
npm run build
npm run prepublishOnly
```

Generate a real compiler trace for this repository without emitting compiled files:

```bash
npm run trace-example
node dist/cli.js ./trace-output --format json
```

## Limitations

- Trace schema can vary by TypeScript version.
- Some events still do not expose direct type names, even with `types.json` mapping. Anonymous labels (`<anonymous type>`, `{}`) are grouped by available file, line and character; unlocated events stay in a separate bucket for each label. Named types still aggregate across locations, showing the largest individual event's location. Durations and shares sum recorded events after filtering; nested events may overlap, so they are not wall-clock time.
- Some events do not carry exact source positions.
- Suggestions are heuristic and should be validated with profiling changes.
