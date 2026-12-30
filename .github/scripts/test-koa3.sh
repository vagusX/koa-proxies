#!/usr/bin/env bash
set -euo pipefail

if [[ "$CACHE_HIT" != true ]]; then
  npm install --ignore-scripts --no-save --package-lock=false koa@3.0.1
fi
node -e "require('assert').strictEqual(require('./node_modules/koa/package.json').version, '3.0.1')"
npm run ci
