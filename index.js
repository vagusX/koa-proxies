/**
 * Dependencies
 */
const { URL } = require('url')
const HttpProxy = require('http-proxy')
const httpProxyCommonUtil = require('http-proxy/lib/http-proxy/common')
const pathMatch = require('path-match')
const url = require('url')

/**
 * Constants
 */

const proxy = HttpProxy.createProxyServer()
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
  upstream.once('aborted', () => {
    const error = new Error('Upstream response aborted')
    error.code = 'ECONNRESET'
    state.fail(error, 502)
  })
  // Node can emit both aborted and error for the same truncated response.
  upstream.once('error', error => state.fail(error, 502))
  dispatch('proxyRes', upstream, req, res)
})

function validTarget (target) {
  if (typeof target === 'string') {
    if (!/^https?:\/\/[^/\s]/i.test(target)) return false
    try {
      return Boolean(new URL(target).hostname)
    } catch (err) {
      return false
    }
  }
  // Preserve http-proxy's structured targets, including Unix sockets.
  return target && typeof target === 'object' &&
    (target.hostname || target.host || target.socketPath) &&
    (!target.protocol || ['http:', 'https:'].includes(target.protocol))
}

function normalizeOptions (options) {
  const opts = typeof options === 'string' ? { target: options } : options
  if (!opts || typeof opts !== 'object' ||
    (opts.target === undefined && opts.forward === undefined)) {
    throw new TypeError('koa-proxies requires a target or forward destination')
  }
  for (const key of ['target', 'forward']) {
    if (opts[key] !== undefined && !validTarget(opts[key])) {
      throw new TypeError(`Invalid koa-proxies ${key}. Expected an HTTP(S) URL or target object`)
    }
  }
  return opts
}

/**
 * Koa Http Proxy Middleware
 */
module.exports = (path, options) => {
  const match = createMatcher(path)
  return async (ctx, next) => {
    const params = match(ctx.path)
    if (!params) return next()

    const dynamic = typeof options === 'function'
    const result = dynamic ? await options.call(options, params, ctx) : options
    // The client may have disconnected while the destination was resolving.
    if (ctx.res.destroyed || ctx.res.writableEnded || ctx.req.aborted) return
    if (dynamic && result === false) return next()
    const opts = normalizeOptions(result)
    const { logs, rewrite, events, ...httpProxyOpts } = opts

    return new Promise((resolve, reject) => {
      ctx.req.oldPath = ctx.req.url

      if (typeof rewrite === 'function') {
        ctx.req.url = rewrite(ctx.req.url, ctx)
      }

      if (logs) {
        typeof logs === 'function' ? logs(ctx, opts.target || opts.forward) : logger(ctx, httpProxyOpts)
      }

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
}

module.exports.proxy = proxy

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
