#!/usr/bin/env bash
set -euo pipefail

# Keep Koa 2 and Koa 3 declarations in separate trees.
koa="$RUNNER_TEMP/koa3"
mkdir -p "$koa"
git archive HEAD | tar -x -C "$koa"

if [[ "$(node -p 'process.versions.node.split(".")[0]')" == 24 ]]; then
  (
    if [[ "$CACHE_HIT" != true ]]; then npm ci --ignore-scripts --prefix test/types; fi
    npm run test:types
  ) &
  locked_pid=$!
fi
cd "$koa"
(
  if [[ "$CACHE_HIT" != true ]]; then
    npm install --ignore-scripts --prefix samples/ts --package-lock=false
  fi
  samples/ts/node_modules/.bin/tsc --project samples/ts/tsconfig.json --noEmit
) &
sample_pid=$!
if [[ "$CACHE_HIT" != true ]]; then
  npm install --ignore-scripts --prefix test/types --no-save --package-lock=false @types/koa@3.0.3
fi
npm run test:types
wait "$sample_pid"
if [[ -n "${locked_pid:-}" ]]; then wait "$locked_pid"; fi
