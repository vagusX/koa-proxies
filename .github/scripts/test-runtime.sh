#!/usr/bin/env bash
set -euo pipefail

export PATH="$RUNNER_TEMP/node/bin:$PATH"
version=$(node --version)
if [[ "$version" != v"${1%.x}".* ]]; then
  echo "::error::Expected Node $1 but found $version"
  exit 1
fi
echo "Running $version on $RUNNER_ARCH (cache hit: ${CACHE_HIT:-false})" | tee -a "$GITHUB_STEP_SUMMARY"

# The two extra projects live outside the checkout so neither can import
# node_modules from the locked installation.
tools="$RUNNER_TEMP/tools"
fresh="$tools/consumer"
mkdir -p "$fresh"
git archive HEAD | tar -x -C "$fresh"

test_fresh() {
  cd "$fresh"
  if [[ -e node_modules ]]; then
    echo "::error::Fresh dependency checks require an empty install directory"
    exit 1
  fi
  if [[ "$CACHE_HIT" == true && "$GITHUB_EVENT_NAME" == pull_request ]]; then
    # Use the day's separately installed dev tools from the parent directory.
    # Resolve all consumer dependencies, including Koa, online in a clean tree.
    node <<'NODE'
const fs = require('fs')
const pkg = require('./package.json')
pkg.dependencies.koa = pkg.devDependencies.koa
delete pkg.devDependencies
fs.writeFileSync('package.json', JSON.stringify(pkg))
NODE
    export PATH="$tools/node_modules/.bin:$PATH"
  fi
  npm install --ignore-scripts --package-lock=false
  # A missing direct dependency must not fall back to a dev tool's copy.
  node <<'NODE'
const fs = require('fs')
const pkg = require('./package.json')
for (const name of new Set([...Object.keys(pkg.dependencies), 'koa'])) {
  const manifest = JSON.parse(fs.readFileSync('node_modules/' + name + '/package.json'))
  console.log('Testing %s@%s', name, manifest.version)
}
NODE
  if [[ "$CACHE_HIT" == true && "$GITHUB_EVENT_NAME" == pull_request ]]; then
    # Lint uses the same sources and dev tools as the cold path.
    npm run lint &
    lint_pid=$!
    # Emit the same three reports in the test process instead of starting
    # another npm + nyc process to read back the raw coverage files.
    nyc --reporter=text --reporter=lcov --reporter=html mocha
    wait "$lint_pid"
  else
    npm run ci
    if [[ "$CACHE_HIT" != true ]]; then mv node_modules "$tools/node_modules"; fi
  fi
}

major=$(node -p 'process.versions.node.split(".")[0]')
test_fresh >"$RUNNER_TEMP/fresh.log" 2>&1 &
fresh_pid=$!
if [[ "$major" == 18 || "$major" == 24 ]]; then
  koa="$RUNNER_TEMP/koa3"
  mkdir -p "$koa"
  git archive HEAD | tar -x -C "$koa"
  (
    cd "$koa"
    if [[ "$CACHE_HIT" != true ]]; then
      npm install --ignore-scripts --no-save --package-lock=false koa@3.0.1
    fi
    node -e "require('assert').strictEqual(require('./node_modules/koa/package.json').version, '3.0.1')"
    npm run ci
  ) >"$RUNNER_TEMP/koa3.log" 2>&1 &
  koa_pid=$!
  bash .github/scripts/test-types.sh >"$RUNNER_TEMP/types.log" 2>&1 &
  types_pid=$!
fi

(
  if [[ "$CACHE_HIT" != true ]]; then npm ci --ignore-scripts; fi
  npm run ci
) >"$RUNNER_TEMP/locked.log" 2>&1 &
locked_pid=$!

# Preserve failures from every background process while keeping output grouped.
status=0
collect() {
  local rc=0
  wait "$1" || rc=$?
  echo "::group::$2"
  cat "$RUNNER_TEMP/$2.log"
  echo "::endgroup::"
  if ((rc == 0)); then echo "Passed $2 checks" >> "$GITHUB_STEP_SUMMARY"; fi
  if ((rc)); then
    echo "::error::$2 checks failed with status $rc"
    status=$rc
  fi
}
collect "$locked_pid" locked
collect "$fresh_pid" fresh
if [[ -n "${koa_pid:-}" ]]; then
  collect "$koa_pid" koa3
  collect "$types_pid" types
fi
exit "$status"
