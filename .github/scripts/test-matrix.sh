#!/usr/bin/env bash
set -euo pipefail

# No shared working directory, PATH, installed dependency tree or nyc output.
run_suite() (
  export PATH="$RUNNER_TEMP/node/bin:$PATH"
  version=$(node --version)
  if [[ "$version" != v"${1%.x}".* ]]; then
    echo "::error::Expected Node $1 but found $version"
    exit 1
  fi
  echo "Running $version (cache hit: ${CACHE_HIT:-false})" | tee -a "$GITHUB_STEP_SUMMARY"
  bash .github/scripts/test-runtime.sh
)

if [[ -n "$SECOND" ]]; then
  (
    export RUNNER_TEMP="$RUNNER_TEMP/second"
    mkdir -p "$RUNNER_TEMP/project"
    git archive HEAD | tar -x -C "$RUNNER_TEMP/project"
    cd "$RUNNER_TEMP/project"
    run_suite "$SECOND"
  ) >"$RUNNER_TEMP/second.log" 2>&1 &
  second_pid=$!
fi

status=0
run_suite "$PRIMARY" &
primary_pid=$!
wait "$primary_pid" || {
  status=$?
  echo "::error::Node $PRIMARY checks failed"
}
if [[ -n "$SECOND" ]]; then
  wait "$second_pid" || {
    status=$?
    echo "::error::Node $SECOND checks failed"
  }
  echo "::group::Node $SECOND"
  cat "$RUNNER_TEMP/second.log"
  echo "::endgroup::"
fi
exit "$status"
