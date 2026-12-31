# Tests

Runtime tests use Mocha, Chai, and Sinon against local HTTP servers. `npm test`
runs them with nyc and fails if production coverage falls below 100% lines,
95% statements, 90% functions or 90% branches. `npm run coverage` writes
`coverage/lcov.info` and the HTML report from that run. CI already runs
`npm test`, so the threshold is enforced on every pull request.

- `test.js` covers the original proxy flows: matching, rewrites, logs, events, and the built-in status map.
- `quality.js` adds boundary matching, error handling, proxy option combinations, and a concurrent request check.

The concurrent test checks that parallel responses stay paired with the request that produced them. It does not assert timings, so the Node version matrix does not depend on a benchmark threshold.
