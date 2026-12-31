/**
 * Dependencies
 */
const { URL } = require('url')
const HttpProxy = require('http-proxy')
const httpProxyCommonUtil = require('http-proxy/lib/http-proxy/common')
const pathMatch = require('path-match')
const url = require('url')
const createUpgrades = require('./upgrade')

/**
 * Constants
 */

const proxy = HttpProxy.createProxyServer()
const upgrades = createUpgrades(proxy, errorStatus)
const route = pathMatch({
  // path-to-regexp options
  sensitive: false,
  strict: false,
  end: false
})

function createMatcher (path) {
  // path-match calls RegExp.exec and attaches keys to the supplied pattern.
  // Keep a private copy so matching cannot change the caller's lastIndex.
  const pattern = path instanceof RegExp ? new RegExp(path) : path
  const match = route(pattern)
  if (!(pattern instanceof RegExp) || (!pattern.global && !pattern.sticky)) return match
  return pathname => {
    pattern.lastIndex = 0
    return match(pathname)
  }
}

// One listener per event, with callbacks scoped to the incoming request.
const requests = new WeakMap()

function dispatch (event, ...args) {
  const state = requests.get(args[1])
  const handler = state && state.events && state.events[event]
  if (typeof handler === 'function') handler(...args)
}

function errorStatus (error) {
  switch (error.code) {
    case 'ETIMEOUT':
    case 'ETIMEDOUT':
      return 504
    case 'ECONNREFUSED':
      return 503
    case 'ECONNRESET':
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
    case 'EPIPE':
      return 502
    default:
      return 500
  }
}

proxy.on('proxyReq', (outgoing, req, res, options) => {
  const state = requests.get(req)
  if (state && options.proxyTimeout) {
    // http-proxy aborts the request on timeout, often producing ECONNRESET.
    outgoing.prependOnceListener('timeout', () => { state.timedOut = true })
  }
  dispatch('proxyReq', outgoing, req, res, options)
})
proxy.on('proxyRes', (upstream, req, res) => {
  const state = requests.get(req)
  if (!state) return
  state.upstream = upstream
  if (state.metrics) {
    state.metrics.upstreamDuration = elapsed(state.start)
    if (!state.manual) {
      const metrics = state.metrics
      metrics.bytesReceived = 0
      upstream.on('data', chunk => { metrics.bytesReceived += Buffer.byteLength(chunk) })
    }
  }
  upstream.once('aborted', () => {
    const error = new Error('Upstream response aborted')
    error.code = 'ECONNRESET'
    state.fail(error, 502)
  })
  // Node can emit both aborted and error for the same truncated response.
  upstream.once('error', error => state.fail(error, 502))
  dispatch('proxyRes', upstream, req, res)
})

function websocketTarget (target) {
  return typeof target === 'string' ? /^wss?:\/\//i.test(target) : target && /^wss?:$/i.test(target.protocol)
}

function validTarget (target, websocket) {
  if (typeof target === 'string') {
    if (!/^(?:https?|wss?):\/\/[^/\s]/i.test(target)) return false
    try {
      return (websocket || !websocketTarget(target)) && Boolean(new URL(target).hostname)
    } catch (err) {
      return false
    }
  }
  // Preserve http-proxy's structured targets, including Unix sockets.
  return target && typeof target === 'object' &&
    (target.hostname || target.host || target.socketPath) &&
    (!target.protocol || ['http:', 'https:'].includes(target.protocol) || (websocket && websocketTarget(target)))
}

function normalizeOptions (options, websocket) {
  const opts = typeof options === 'string' ? { target: options } : options
  if (!opts || typeof opts !== 'object' ||
    (opts.target === undefined && (websocket || opts.forward === undefined))) {
    throw new TypeError('koa-proxies requires a target or forward destination')
  }
  for (const key of ['target', 'forward']) {
    if (opts[key] !== undefined && !validTarget(opts[key], websocket && key === 'target')) {
      throw new TypeError(`Invalid koa-proxies ${key}. Expected a supported URL or target object`)
    }
  }
  return opts
}

/**
 * Koa Http Proxy Middleware
 */
module.exports = (path, options) => {
  const match = createMatcher(path)
  async function resolveOptions (ctx, websocket) {
    const params = match(ctx.path)
    if (!params) return false
    const dynamic = typeof options === 'function'
    const result = dynamic ? await options.call(options, params, ctx) : options
    if (dynamic && result === false) return false
    if (websocket && (!result || result.ws !== true)) return false
    // A ws(s) endpoint is upgrade-only. HTTP(S) destinations can serve both.
    if (!websocket && result && result.ws === true && websocketTarget(result.target)) return false
    return normalizeOptions(result, websocket)
  }

  function prepare (ctx, opts) {
    const { logs, rewrite, events, ...httpProxyOpts } = opts
    ctx.req.oldPath = ctx.req.url
    if (typeof rewrite === 'function') ctx.req.url = rewrite(ctx.req.url, ctx)
    if (logs) {
      typeof logs === 'function' ? logs(ctx, opts.target || opts.forward) : logger(ctx, httpProxyOpts)
    }
    delete httpProxyOpts.onComplete
    return { events, httpProxyOpts }
  }

  async function middleware (ctx, next) {
    const opts = await resolveOptions(ctx, false)
    // The client may have disconnected while the destination was resolving.
    if (ctx.res.destroyed || ctx.res.writableEnded || ctx.req.aborted) return
    if (!opts) return next()
    const { events, httpProxyOpts } = prepare(ctx, opts)
    return new Promise((resolve, reject) => {
      const { req, res } = ctx
      const state = { events, fail }
      requests.set(req, state)
      if (typeof opts.onComplete === 'function') {
        state.start = process.hrtime()
        state.manual = httpProxyOpts.selfHandleResponse
        state.metrics = { originalUrl: req.oldPath, targetUrl: destination(ctx, httpProxyOpts) }
      }

      function complete (outcome, error) {
        const result = state.metrics
        if (!result) return
        state.metrics = null
        Object.assign(result, { duration: elapsed(state.start), statusCode: res.statusCode, outcome, error })
        // A metrics backend failure must not alter the HTTP response.
        const report = err => ctx.app.emit('error', err, ctx)
        try {
          Promise.resolve(opts.onComplete(result, ctx)).catch(report)
        } catch (err) {
          report(err)
        }
      }

      function cleanup () {
        requests.delete(req)
        res.removeListener('close', onClose)
        res.removeListener('finish', onFinish)
      }

      function onClose () {
        complete('aborted')
        cleanup()
        reject(new Error(`Http response closed while proxying ${req.oldPath}`))
      }

      function onFinish () {
        cleanup()
        complete('success')
        resolve()
      }

      function fail (error, status, target) {
        if (!requests.has(req)) return
        // Older Node versions can report the outgoing error before res.close.
        if (req.aborted || res.destroyed) return onClose()
        const upstream = state.upstream
        cleanup()
        try {
          if (upstream) {
            upstream.unpipe(res)
            // Discard headers copied from a response we cannot deliver.
            if (!res.headersSent && !httpProxyOpts.selfHandleResponse) {
              for (const name of Object.keys(upstream.headers)) res.removeHeader(name)
            }
          }
          if (events && typeof events.error === 'function') {
            events.error(error, req, res, target)
          }
          if (!res.headersSent) ctx.status = state.timedOut ? 504 : status
          else if (!res.writableEnded) res.destroy()
          resolve()
        } catch (err) {
          reject(err)
        } finally {
          complete(state.timedOut || status === 504 ? 'timeout' : 'error', error)
        }
      }

      res.once('close', onClose)
      res.once('finish', onFinish)
      try {
        proxy.web(req, res, httpProxyOpts, (error, request, response, target) => {
          fail(error, errorStatus(error), target)
        })
      } catch (error) {
        cleanup()
        complete('error', error)
        reject(error)
      }
    })
  }

  return upgrades.register(middleware, resolveOptions, prepare)
}

module.exports.proxy = proxy
module.exports.upgrade = upgrades.handler

function elapsed (start) {
  const [seconds, nanos] = process.hrtime(start)
  return seconds * 1000 + nanos / 1e6
}

function destination (ctx, httpProxyOpts) {
  // Because the proxying is done by http-proxy, Getting correct proxied url needs imitating the behavior of http-proxy. **BE CAUTION** that here we rely on inner implementation of http-proxy.
  // See https://github.com/http-party/node-http-proxy/blob/master/lib/http-proxy/common.js#L33
  const outgoing = {}
  let dest
  try {
    const target = httpProxyOpts.target || httpProxyOpts.forward
    // eslint-disable-next-line node/no-deprecated-api
    const httpProxyOpts2 = { ...httpProxyOpts, target: typeof target === 'string' ? url.parse(target) : target }
    httpProxyCommonUtil.setupOutgoing(outgoing, httpProxyOpts2, ctx.req)
    if (outgoing.socketPath) return `unix:${outgoing.socketPath}:${outgoing.path}`
    const hostname = outgoing.hostname || outgoing.host
    const host = outgoing.hostname && hostname.includes(':') && !hostname.startsWith('[')
      ? `[${hostname}]` : hostname
    dest = new URL(`${httpProxyOpts2.target.protocol || 'http:'}//${host}${outgoing.path}`)
    if (httpProxyOpts2.target.port) dest.port = String(httpProxyOpts2.target.port)
  } catch (err) {
    return undefined
  }
  return String(dest)
}

function logger (ctx, httpProxyOpts) {
  const dest = destination(ctx, httpProxyOpts)
  if (!dest) {
    console.error('Error occurs when logging. Please check if target is a valid URL.')
  }
  console.log('%s - %s %s proxy to -> %s', new Date().toISOString(), ctx.req.method, ctx.req.oldPath, `${dest || httpProxyOpts.target || httpProxyOpts.forward}`)
}
