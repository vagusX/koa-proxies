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
proxy.on('proxyRes', (...args) => dispatch('proxyRes', ...args))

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

      requests.set(ctx.req, { events })

      // Let the promise be solved correctly after the proxy.web.
      // The solution comes from https://github.com/nodejitsu/node-http-proxy/issues/951#issuecomment-179904134
      ctx.res.once('close', () => {
        requests.delete(ctx.req)
        reject(new Error(`Http response closed while proxying ${ctx.req.oldPath}`))
      })

      ctx.res.once('finish', () => {
        requests.delete(ctx.req)
        resolve()
      })

      proxy.web(ctx.req, ctx.res, httpProxyOpts, (e, ...args) => {
        dispatch('error', e, ctx.req, ctx.res, ...args.slice(2))
        requests.delete(ctx.req)

        const status = {
          ECONNREFUSED: 503,
          ETIMEOUT: 504
        }[e.code]
        ctx.status = status || 500
        resolve()
      })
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
