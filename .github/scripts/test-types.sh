#!/usr/bin/env bash
set -euo pipefail

# Keep Koa 2 and Koa 3 declarations in separate trees.
koa="$RUNNER_TEMP/koa3"

# Each compiler maintains its own input hashes. A changed declaration or
# test invalidates TypeScript's cached diagnostics.
check_types() {
  (
    cd test/types
    for config in tsconfig.json tsconfig.legacy.json; do
      node_modules/.bin/tsc -p "$config" --incremental --tsBuildInfoFile "node_modules/$config.tsbuildinfo"
      echo "Compiled $config against $1 fixture" | tee -a "$GITHUB_STEP_SUMMARY"
    done
  )
}

# Check the fixture before compiling, including when restored from cache.
check_koa_types() {
  node - "$1" <<'NODE'
const assert = require('assert')
const actual = require('./test/types/node_modules/@types/koa/package.json').version
const expected = process.argv[2] || require('./test/types/package.json').devDependencies['@types/koa']
assert.strictEqual(actual, expected)
NODE
}

if [[ "$(node -p 'process.versions.node.split(".")[0]')" == 24 ]]; then
  (
    if [[ "$CACHE_HIT" != true ]]; then npm ci --ignore-scripts --prefix test/types; fi
    check_koa_types ""
    check_types "Koa 2"
  ) &
  locked_pid=$!
fi
cd "$koa"
(
  if [[ "$CACHE_HIT" != true ]]; then
    npm install --ignore-scripts --prefix samples/ts --package-lock=false
  fi
  samples/ts/node_modules/.bin/tsc --project samples/ts/tsconfig.json --noEmit \
    --incremental --tsBuildInfoFile samples/ts/node_modules/sample.tsbuildinfo
) &
sample_pid=$!
if [[ "$CACHE_HIT" != true ]]; then
  npm install --ignore-scripts --prefix test/types --no-save --package-lock=false @types/koa@3.0.3
fi
check_koa_types 3.0.3
check_types "Koa 3"
wait "$sample_pid"
echo "Compiled Koa 3 sample" | tee -a "$GITHUB_STEP_SUMMARY"
if [[ -n "${locked_pid:-}" ]]; then wait "$locked_pid"; fi
