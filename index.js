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

// One listener per event, with callbacks scoped to the incoming request.
const requests = new WeakMap()

function dispatch (event, ...args) {
  const state = requests.get(args[1])
  const handler = state && state.events && state.events[event]
  if (typeof handler === 'function') handler(...args)
}

proxy.on('proxyReq', (...args) => dispatch('proxyReq', ...args))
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

/**
 * Koa Http Proxy Middleware
 */
module.exports = (path, options) => {
  return (ctx, next) => {
    // create a match function
    const match = route(path)
    const params = match(ctx.path)
    if (!params) return next()

    let opts
    if (typeof options === 'function') {
      opts = options.call(options, params, ctx)
      if (opts === false) {
        return next()
      }
    } else {
      opts = Object.assign({}, options)
    }

    const { logs, rewrite, events, ...httpProxyOpts } = opts

    return new Promise((resolve, reject) => {
      ctx.req.oldPath = ctx.req.url

      if (typeof rewrite === 'function') {
        ctx.req.url = rewrite(ctx.req.url, ctx)
      }

      if (logs) {
        typeof logs === 'function' ? logs(ctx, opts.target) : logger(ctx, httpProxyOpts)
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
          if (!res.headersSent) ctx.status = status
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
          const status = { ECONNREFUSED: 503, ETIMEOUT: 504 }[error.code]
          fail(error, status || 500, target)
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
    // eslint-disable-next-line node/no-deprecated-api
    const httpProxyOpts2 = { ...httpProxyOpts, target: url.parse(httpProxyOpts.target || '') }
    httpProxyCommonUtil.setupOutgoing(outgoing, httpProxyOpts2, ctx.req)
    dest = new URL('', `${httpProxyOpts2.target.protocol}//${outgoing.host}${outgoing.path}`)
  } catch (err) {
    console.error('Error occurs when logging. Please check if target is a valid URL.')
  }
  console.log('%s - %s %s proxy to -> %s', new Date().toISOString(), ctx.req.method, ctx.req.oldPath, `${dest || httpProxyOpts.target}`)
}
