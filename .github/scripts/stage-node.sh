#!/usr/bin/env bash
set -euo pipefail

# Keep the matching Node and npm from setup-node without headers or manuals.
prefix=$(node -p "require('path').resolve(process.execPath, '../..')")
dist=$1
mkdir -p "$dist/bin" "$dist/lib/node_modules"
cp -a "$prefix/bin/node" "$prefix/bin/npm" "$prefix/bin/npx" "$dist/bin"
cp -a "$prefix/lib/node_modules/npm" "$dist/lib/node_modules/"
