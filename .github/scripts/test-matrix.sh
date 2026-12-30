#!/usr/bin/env bash
set -euo pipefail

export PATH="$RUNNER_TEMP/node/bin:$PATH"
version=$(node --version)
if [[ "$version" != v"${1%.x}".* ]]; then
  echo "::error::Expected Node $1 but found $version"
  exit 1
fi
echo "Running $version on $RUNNER_ARCH (cache hit: ${CACHE_HIT:-false})" | tee -a "$GITHUB_STEP_SUMMARY"
exec bash .github/scripts/test-runtime.sh
