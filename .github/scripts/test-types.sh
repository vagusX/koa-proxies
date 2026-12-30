#!/usr/bin/env bash
set -euo pipefail

# Keep Koa 2 and Koa 3 declarations in separate trees.
koa="$RUNNER_TEMP/koa3"
mkdir -p "$koa"
if [[ ! -f "$koa/package.json" ]]; then git archive HEAD | tar -x -C "$koa"; fi

# Each compiler maintains its own input hashes. A changed declaration or
# test invalidates TypeScript's cached diagnostics.
check_types() {
  (
    cd test/types
    for config in tsconfig.json tsconfig.legacy.json; do
      node_modules/.bin/tsc -p "$config" --incremental --tsBuildInfoFile "node_modules/$config.tsbuildinfo"
    done
  )
}

if [[ "$(node -p 'process.versions.node.split(".")[0]')" == 24 ]]; then
  (
    if [[ "$CACHE_HIT" != true ]]; then npm ci --ignore-scripts --prefix test/types; fi
    check_types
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
check_types
wait "$sample_pid"
if [[ -n "${locked_pid:-}" ]]; then wait "$locked_pid"; fi
