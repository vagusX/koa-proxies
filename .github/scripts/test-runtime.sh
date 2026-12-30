#!/usr/bin/env bash
set -euo pipefail

# Keep the fresh install completely separate from the locked dependency tree,
# including npm's hidden lockfile and nyc's coverage output.
fresh=$(mktemp -d)
trap 'rm -rf "$fresh"' EXIT
git archive HEAD | tar -x -C "$fresh"

(
  cd "$fresh"
  echo "Resolving from the manifest on $(node --version), npm $(npm --version)"
  # Don't spend time revalidating the same day's cached package metadata.
  # Re-resolve without a lockfile or an installed dependency tree every time.
  if [[ "$CACHE_HIT" == true && "$GITHUB_EVENT_NAME" == pull_request ]]; then
    if ! npm install --offline --ignore-scripts --package-lock=false; then
      echo "Incomplete registry cache. Retrying in a clean directory."
      rm -rf node_modules
      npm install --ignore-scripts --package-lock=false
    fi
  else
    npm install --ignore-scripts --package-lock=false
  fi
  npm run ci
) >"$RUNNER_TEMP/fresh.log" 2>&1 &
fresh_pid=$!

if [[ "$CACHE_HIT" != true ]]; then
  npm ci --ignore-scripts
fi
npm run ci
status=0
wait "$fresh_pid" || status=$?
echo "::group::Fresh dependencies"
cat "$RUNNER_TEMP/fresh.log"
echo "::endgroup::"
exit "$status"
