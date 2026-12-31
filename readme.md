# Koa Proxies

![NPM](https://img.shields.io/npm/v/koa-proxies.svg)

[![Node.js CI](https://github.com/vagusX/koa-proxies/actions/workflows/node.js.yml/badge.svg)](https://github.com/vagusX/koa-proxies/actions/workflows/node.js.yml)
[![NPM Downloads](https://img.shields.io/npm/dm/koa-proxies.svg)](https://www.npmjs.com/package/koa-proxies)
[![Greenkeeper badge](https://badges.greenkeeper.io/vagusX/koa-proxies.svg)](https://greenkeeper.io/)

> [Koa 2 and 3](https://github.com/koajs/koa) middleware for HTTP proxy

Koa 3 requires Node.js 18 or newer. Koa 2 remains supported.

Powered by [`http-proxy`](https://github.com/nodejitsu/node-http-proxy).

## Installation

```bash
$ npm install koa-proxies --save
```

## Options

Pass an absolute HTTP(S) URL as shorthand for `{ target: url }`, or use an
options object to configure the underlying `http-proxy` request.

```js
app.use(proxy('/assets', 'https://static.example.com'))
```

The options callback may return a URL, an options object, or `false` to pass
control to the next middleware. It may also return a promise of any of these.
Koa receives rejected lookups and invalid configuration as errors.

```js
app.use(proxy('/api/:service', async ({ service }, ctx) => {
  const target = await lookupService(service)
  if (!target) return false
  return {
    target,
    changeOrigin: true,
    proxyTimeout: 5000,
    rewrite: path => path.replace(/^\/api/, ''),
    events: {
      proxyReq (outgoing) {
        outgoing.setHeader('x-request-id', ctx.state.requestId)
      }
    }
  }
}))
```

Here `lookupService` resolves trusted backend URLs, and earlier middleware sets
`ctx.state.requestId`. Only the options callback is awaited. Keep `rewrite`,
logging and event handlers synchronous.

### http-proxy events

```js
options.events = {
  error (err, req, res) { },
  proxyReq (proxyReq, req, res) { },
  proxyRes (proxyRes, req, res) { }
}
```

Each request uses the events returned for that request. An error handler can
send its own response with `res.writeHead(...).end(...)`. Otherwise the proxy
uses these status codes when it can still send headers.

| Failure | Status |
| --- | --- |
| Upstream timeout, including `proxyTimeout` | 504 |
| Connection refused | 503 |
| DNS lookup failure, unreachable host, broken pipe or upstream reset | 502 |
| Other proxy errors | 500 |

An incomplete upstream body terminates the downstream stream if headers have
already been sent. A response that has not started can still return a 502.
The proxy streams responses directly to `ctx.res`.

### log option
```js
// enable log
options.logs = true; // or false

// custom log function
options.logs = (ctx, target) => {
  console.log('%s - %s %s proxy to -> %s', new Date().toISOString(), ctx.req.method, ctx.req.oldPath, new URL(ctx.req.url, target))
}
```

## Usage

```js
// dependencies
const Koa = require('koa')
const proxy = require('koa-proxies')
const httpsProxyAgent = require('https-proxy-agent')

const app = new Koa()

// middleware
app.use(proxy('/octocat', {
  target: 'https://api.github.com/users/',
  changeOrigin: true,
  agent: new httpsProxyAgent('http://1.2.3.4:88'), // if you need or just delete this line
  rewrite: path => path.replace(/^\/octocat(\/|\/\w+)?$/, '/vagusx'),
  logs: true
}))
```
The 2nd parameter `options` can be a function. It will be called with the path matching result (see [path-match](https://www.npmjs.com/package/path-match) for details) and Koa `ctx` object. You can leverage this feature to dynamically set proxy. Here is an example:

```js
// dependencies
const Koa = require('koa')
const proxy = require('koa-proxies')

const app = new Koa()

// middleware
app.use(proxy('/octocat/:name', (params, ctx) => {
  return {
    target: 'https://api.github.com/',
    changeOrigin: true,
    rewrite: () => `/users/${params.name}`,
    logs: true
  }})
)
```
Moreover, if the `options` function return `false`, then the proxy will be bypassed. This allows the middleware to bail out even if path matching succeeds, which could be helpful if you need complex logic to determine whether to proxy or not.


### WebSocket upgrades

Enable `ws: true` and register one upgrade listener on the Node server. The
listener uses the same path matcher, options callback, `rewrite` and logging
as HTTP. A `ws://` or `wss://` target handles upgrades only. An `http://` or
`https://` target supports both regular requests and upgrades.

```js
const Koa = require('koa')
const proxy = require('koa-proxies')
const app = new Koa()

const chat = proxy('/chat/:room', (params, ctx) => {
  if (ctx.get('origin') !== 'https://app.example.com') ctx.throw(403)
  return {
    ws: true,
    target: 'ws://127.0.0.1:8080',
    changeOrigin: true,
    proxyTimeout: 5000,
    rewrite: path => path.replace(/^\/chat/, '/rooms'),
    events: {
      proxyReqWs (outgoing, req, socket, options, head) {
        outgoing.setHeader('x-room', encodeURIComponent(params.room))
      },
      wsError (error, req, socket) {
        console.error('WebSocket proxy failed', error.message)
      }
    }
  }
})

const server = app.listen(3000)
server.on('upgrade', chat.upgrade)
```

**Check authentication and allowed origins during the upgrade.** Node sends
upgrades directly to the server listener, skipping the normal Koa middleware
stack. Each handshake gets a fresh context. Do not assume that middleware
has populated `ctx.state` or a session. Use `ctx.throw(401)` or `ctx.throw(403)`
to deny access. Returning `false` lets the next route try the same request.

For multiple routes or to use your own `app.context`, replace the last line
with a single dispatcher. Registering a listener per route would let multiple
listeners write to the same socket.

```js
const feed = proxy('/feed', { target: 'wss://feed.example.com', ws: true })
server.on('upgrade', proxy.upgrade(app, chat, feed))
```

The dispatcher tries routes in order and returns 404 if no route accepts the
upgrade. The single-route `chat.upgrade` listener uses a default Koa context.
Register the middleware via `app.use` separately if it should handle HTTP too.
`proxyTimeout` applies to the upstream handshake. After a successful upgrade,
the proxy tunnels both directions until the connection closes.

### TypeScript

Pass your application's state and context types to type the options and logging
callbacks, as well as the returned middleware:

```ts
import proxy = require('koa-proxies')

proxy<{ userId: string }, { tenant: string }>('/api', (params, ctx) => ({
  target: `https://${ctx.tenant}.example.com`,
  logs: ctx => console.log(ctx.state.userId)
}))
```

The options interface extends `http-proxy`'s `ServerOptions` and requires a
string target. The `rewrite(path, ctx)` callback receives the same typed context.
The underlying proxy server is available as `proxy.proxy`. If TypeScript widens
an async bypass result to `boolean`, use `return false as const`.

These types describe fields provided by your application; they do not create or
validate those fields at runtime. Existing calls without type arguments and
options callbacks returning `false` remain supported.

### Attention

Please make sure that `koa-proxies` is in front of `koa-bodyparser` to avoid this [issue 55](https://github.com/vagusX/koa-proxies/issues/55)

```js
const Koa = require('koa')
const app = new Koa()
const proxy = require('koa-proxies')
const bodyParser = require('koa-bodyparser')

app.use(proxy('/user', {
  target: 'http://example.com',
  changeOrigin: true
}))

app.use(bodyParser())
```

## Development checks

```sh
npm ci
npm run ci
```

This uses the committed lockfile for a reproducible baseline. CI also runs the
same lint, runtime tests and coverage checks with freshly resolved dependencies
on every Node version in the matrix. To reproduce that check, use a fresh
checkout with no `node_modules` and run:

```sh
npm install --package-lock=false
npm run ci
```

Linux x64 runs Node 20 and 22. Linux ARM64 runs Node 12, 14, 16, 18 and 24.
Each runtime job runs locked and fresh suites in separate project directories.
On a warm PR run, npm still installs the package's direct dependencies and Koa
online into an empty directory, ignoring both lockfiles and installed trees.
Development tools come from a separate, daily, unpinned installation.
A cache miss or a master push also resolves all dev dependencies from scratch.
Cache keys include the suite, runtime, manifests, lockfiles, CI scripts,
workflow and UTC date.
Node 18 and 24 share their Koa 3 fixtures with the compiler checks. Each
compiler configuration uses its own incremental build metadata. Node 22
uploads the locked coverage report to Codecov and GitHub Actions.

The Actions job summary reports the Node patch version, cache hit and
completed suites. For timing comparisons use the median of consecutive
successful first attempts, grouped by cache status. Subtract the run's
`created_at` from `updated_at` to include runner queue time. The sum of job
durations measures runner usage and can exceed the elapsed time.

The lockfile-free install ignores the repository lockfile and resolves the ranges in
`package.json`. Failures in either installation mode fail CI. A library's
lockfile does not constrain its consumers' dependency versions: these checks
cover the locked baseline and a fresh resolution, not every possible downstream
dependency combination.

Runtime tests use local HTTP fixtures and run on Node 12, 14, 16, 18, 20, 22 and
24 in CI. Older versions remain compatibility checks, not security-support
recommendations. Coverage is saved as a `coverage` artifact in the
[CI run](https://github.com/vagusX/koa-proxies/actions/workflows/node.js.yml).

Koa 3.0.1 runtime tests, Koa 3 type declaration checks and the TypeScript sample
compile check also run on Node 18 and 24.

Type declaration checks use a separate modern toolchain; see
[test/types](test/types/README.md) for the locked setup and commands.

[![JavaScript Style Guide](https://cdn.rawgit.com/feross/standard/master/badge.svg)](https://github.com/feross/standard)
