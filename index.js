/**
 * Dependencies
 */
const { URL } = require('url')
const HttpProxy = require('http-proxy')
const httpProxyCommonUtil = require('http-proxy/lib/http-proxy/common')
const compile = require('path-to-regexp')
const url = require('url')
const createUpgrades = require('./upgrade')

/**
 * Constants
 */

const proxy = HttpProxy.createProxyServer()
const upgrades = createUpgrades(proxy, errorStatus)

function createMatcher (path) {
  // Combining RegExp sources discards their individual flags and can shift
  // the capture indices for all subsequent routes.
  if (Array.isArray(path)) {
    const matches = path.map(createMatcher)
    return pathname => {
      for (const match of matches) {
        const params = match(pathname)
        if (params) return params
      }
      return false
    }
  }

  const keys = []
  const regex = path instanceof RegExp
    ? new RegExp(path)
    : compile(path, keys, { sensitive: false, strict: false, end: false })
  return pathname => {
    regex.lastIndex = 0
    const captures = regex.exec(pathname)
    if (!captures) return false
    const params = {}
    for (let i = 1; i < captures.length; i++) {
      const raw = captures[i]
      if (!raw) continue
      const key = keys[i - 1]
      let decoded
      try {
        decoded = decodeURIComponent(raw)
      } catch (error) {
        throw Object.assign(new URIError('failed to decode param "' + raw + '"'), {
          status: 400, statusCode: 400, expose: true
        })
      }
      params[key ? key.name : i - 1] = key && key.repeat ? decoded.split(key.delimiter) : decoded
    }
    return params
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

      function cleanup () {
        requests.delete(req)
        res.removeListener('close', onClose)
        res.removeListener('finish', onFinish)
      }

      function onClose () {
        cleanup()
        reject(new Error(`Http response closed while proxying ${req.oldPath}`))
      }

      function onFinish () {
        cleanup()
        resolve()
      }

      function fail (error, status, target) {
        if (!requests.has(req)) return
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
        reject(error)
      }
    })
  }

  return upgrades.register(middleware, resolveOptions, prepare)
}

module.exports.proxy = proxy
module.exports.upgrade = upgrades.handler

function logger (ctx, httpProxyOpts) {
  // Because the proxying is done by http-proxy, Getting correct proxied url needs imitating the behavior of http-proxy. **BE CAUTION** that here we rely on inner implementation of http-proxy.
  // See https://github.com/http-party/node-http-proxy/blob/master/lib/http-proxy/common.js#L33
  const outgoing = {}
  let dest
  try {
    const target = httpProxyOpts.target || httpProxyOpts.forward
    // eslint-disable-next-line node/no-deprecated-api
    const httpProxyOpts2 = { ...httpProxyOpts, target: typeof target === 'string' ? url.parse(target) : target }
    httpProxyCommonUtil.setupOutgoing(outgoing, httpProxyOpts2, ctx.req)
    dest = outgoing.socketPath
      ? `unix:${outgoing.socketPath}:${outgoing.path}`
      : new URL('', `${httpProxyOpts2.target.protocol || 'http:'}//${outgoing.host || outgoing.hostname}${outgoing.path}`)
  } catch (err) {
    console.error('Error occurs when logging. Please check if target is a valid URL.')
  }
  console.log('%s - %s %s proxy to -> %s', new Date().toISOString(), ctx.req.method, ctx.req.oldPath, `${dest || httpProxyOpts.target || httpProxyOpts.forward}`)
}
