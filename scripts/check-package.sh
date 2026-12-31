#!/usr/bin/env bash
set -euo pipefail

# Test the same archive that can be passed to the publishing job.
consumer=$(mktemp -d)
trap 'rm -rf "$consumer"' EXIT
out=${1:-"$consumer/package"}
mkdir -p "$out"
out=$(cd "$out" && pwd)
npm pack --json --ignore-scripts --pack-destination "$out" > "$consumer/pack.json"
archive=$(node - "$consumer/pack.json" <<'NODE'
const assert = require('node:assert/strict')
const [pack] = require(process.argv[2])
const files = pack.files.map(file => file.path)
for (const name of ['index.js', 'index.d.ts', 'upgrade.js', 'LICENSE', 'package.json', 'readme.md']) {
  assert(files.includes(name), 'Missing package file ' + name)
}
const allowed = new Set([
  'LICENSE', 'CHANGELOG.md', 'readme.md', 'package.json', 'index.d.ts',
  'index.js', 'upgrade.js', 'request-body.js', 'response.js'
])
for (const name of files) {
  assert(allowed.has(name), 'Unexpected package file ' + name)
}
assert.equal(pack.name, 'koa-proxies')
assert.equal(pack.version, require('./package.json').version)
console.log(pack.filename)
NODE
)
npm publish --dry-run --ignore-scripts "$out/$archive"
# The publish job accepts only the exact file checked in this job.
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  echo "archive=$archive" >> "$GITHUB_OUTPUT"
  echo "digest=$(shasum -a 256 "$out/$archive" | cut -d ' ' -f 1)" >> "$GITHUB_OUTPUT"
fi
cd "$consumer"
echo '{"private":true}' > package.json
npm install --ignore-scripts --no-audit --no-fund "$out/$archive" koa@3
node <<'NODE'
const assert = require('node:assert/strict')
const Koa = require('koa')
const proxy = require('koa-proxies')
const middleware = proxy('/test', 'http://localhost')
assert.equal(typeof middleware.upgrade, 'function')
assert.equal(typeof proxy.upgrade(new Koa().use(middleware), middleware), 'function')
NODE
