const { ServerResponse, STATUS_CODES } = require('http')

function rejectUpgrade (socket, status) {
  if (socket.destroyed || socket.writableEnded) return
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

module.exports = function createUpgrades (proxy, errorStatus) {
  const routes = new WeakMap()
  const pending = new WeakMap()

  // http-proxy emits proxyReqWs synchronously before it sends the handshake.
  proxy.on('proxyReqWs', (outgoing, req, socket, options, head) => {
    const state = pending.get(req)
    if (!state) return
    state.outgoing = outgoing
    outgoing.once('upgrade', (response, upstream) => {
      state.started = true
      state.upstream = upstream
      if (socket.destroyed) return upstream.destroy()
      // Let http-proxy finish writing the 101 and connecting both streams.
      process.nextTick(() => {
        if (socket.destroyed || state.failed) return
        state.opened = true
        state.notify('wsOpen')
      })
    })
    outgoing.once('response', response => {
      state.started = true
      response.once('error', () => socket.destroy())
    })
    if (options.proxyTimeout) {
      outgoing.setTimeout(options.proxyTimeout, () => {
        const error = new Error('WebSocket handshake timed out')
        error.code = 'ETIMEDOUT'
        outgoing.destroy(error)
      })
    }
    const hook = state.events && state.events.proxyReqWs
    if (typeof hook === 'function') hook(outgoing, req, socket, options, head)
  })

  function handler (app, ...middlewares) {
    const entries = middlewares.map(middleware => {
      const entry = routes.get(middleware)
      if (!entry) throw new TypeError('Expected a koa-proxies middleware')
      return entry
    })

    return async function upgrade (req, socket, head) {
      socket.on('error', () => socket.destroy())
      if (req.method !== 'GET' || !/^websocket$/i.test(req.headers.upgrade)) {
        return rejectUpgrade(socket, 400)
      }

      const state = { notify }
      function notify (name) {
        const hook = state.events && state.events[name]
        if (typeof hook !== 'function') return
        try {
          Promise.resolve(hook(state.upstream, req, socket)).catch(fail)
        } catch (error) {
          fail(error)
        }
      }
      socket.once('close', () => {
        if (state.upstream) state.upstream.destroy()
        else if (state.outgoing) state.outgoing.destroy()
        if (state.opened) notify('wsClose')
      })

      function fail (error) {
        if (state.failed || socket.destroyed) return
        state.failed = true
        const hook = state.events && state.events.wsError
        try {
          if (typeof hook === 'function') {
            Promise.resolve(hook(error, req, socket)).catch(() => socket.destroy())
          }
        } catch (err) {
          return socket.destroy()
        }
        // Never append an HTTP response to an established tunnel.
        if (state.started) return socket.destroy()
        const status = error && error.status
        rejectUpgrade(socket, Number.isInteger(status) && status >= 400 && status < 500 ? status : errorStatus(error || {}))
      }

      try {
        if (!app) {
          const Koa = require('koa')
          app = new Koa()
        }
        const ctx = app.createContext(req, new ServerResponse(req))
        for (const entry of entries) {
          const opts = await entry.resolveOptions(ctx, true)
          if (socket.destroyed || socket.writableEnded) return
          if (!opts) continue
          state.events = opts.events
          const { httpProxyOpts } = entry.prepare(ctx, opts)
          pending.set(req, state)
          proxy.ws(req, socket, head || Buffer.alloc(0), httpProxyOpts, fail)
          return
        }
        rejectUpgrade(socket, 404)
      } catch (error) {
        // A synchronous proxyReqWs hook may throw before http-proxy installs
        // its error listener. Also consume the later socket hang-up.
        if (state.outgoing) {
          state.outgoing.once('error', fail)
          state.outgoing.destroy()
        }
        fail(error)
      } finally {
        pending.delete(req)
      }
    }
  }

  function register (middleware, resolveOptions, prepare) {
    routes.set(middleware, { resolveOptions, prepare })
    middleware.upgrade = handler(null, middleware)
    return middleware
  }

  return { register, handler }
}
