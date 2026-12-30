#!/usr/bin/env bash
set -euo pipefail

# Each compiler resolves from its own node_modules via tsconfig paths.
(
  if [[ "$CACHE_HIT" != true ]]; then npm install --ignore-scripts --prefix test/types --no-save --package-lock=false @types/koa@3.0.3; fi
  npm run test:types
) &
types_pid=$!
(
  if [[ "$CACHE_HIT" != true ]]; then npm install --ignore-scripts --prefix samples/ts --package-lock=false; fi
  samples/ts/node_modules/.bin/tsc --project samples/ts/tsconfig.json --noEmit
) &
sample_pid=$!
if [[ "$CACHE_HIT" != true ]]; then npm install --ignore-scripts --no-save --package-lock=false koa@3.0.1; fi
node -e "require('assert').strictEqual(require('./node_modules/koa/package.json').version, '3.0.1')"
npm run ci
wait "$types_pid"
wait "$sample_pid"
