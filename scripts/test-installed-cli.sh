#!/usr/bin/env bash
set -euo pipefail

# Run from the repository root after building.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# npm versions can print lifecycle output alongside the package filename.
npm pack --ignore-scripts --pack-destination "$tmp"
shopt -s nullglob
packages=("$tmp"/*.tgz)
if (( ${#packages[@]} != 1 )); then
  echo "Expected exactly one npm tarball in $tmp" >&2
  exit 1
fi
npm install --prefix "$tmp/install" --ignore-scripts --no-audit --no-fund "${packages[0]}"
bin="$tmp/install/node_modules/.bin/ts-why-slow"
trace="$PWD/fixtures/trace/basic"

"$bin" --help | grep -q 'Usage: ts-why-slow'
"$bin" "$trace" --top 1 --format json > "$tmp/report.json"
node -e 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))' "$tmp/report.json"

for value in 1.5 10abc; do
  if "$bin" "$trace" --top "$value" > "$tmp/out" 2> "$tmp/err"; then
    echo "Expected --top $value to fail" >&2
    exit 1
  fi
  grep -Fq -- "--top must be a positive integer. Received: $value" "$tmp/err"
done

mkdir "$tmp/trace"
cp "$trace/trace.json" "$tmp/trace/trace.json"
if "$bin" "$tmp/trace" --format json --output "$tmp/trace/trace.json" > "$tmp/out" 2> "$tmp/err"; then
  echo "Expected --output to reject the trace input" >&2
  exit 1
fi
grep -Fq -- "Refusing to overwrite trace input" "$tmp/err"
cmp "$trace/trace.json" "$tmp/trace/trace.json"
