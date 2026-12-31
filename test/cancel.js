const assert = require('assert')
const http = require('http')
const { once } = require('events')
const proxy = require('..')
const { startServer, closeServer } = require('./util')

describe('client cancellation', () => {
  it('discards late upstream events only for closed clients', () => {
    const req = {}
    let destroyed = 0
    const stream = { destroy () { destroyed++ } }
    proxy.proxy.emit('proxyReq', stream, req, { destroyed: true }, {})
    proxy.proxy.emit('proxyRes', stream, req, { destroyed: true })
    proxy.proxy.emit('proxyRes', stream, req, { destroyed: false })
    assert.strictEqual(destroyed, 2)
  })

  for (const mode of ['while waiting for headers', 'mid-stream', 'with Expect: 100-continue', 'with configured Expect']) {
    it('closes the upstream ' + mode, async () => {
      const streaming = mode === 'mid-stream'
      const headers = mode.startsWith('with Expect') ? { expect: '100-continue' } : {}
      const configured = mode === 'with configured Expect' ? { Expect: '100-continue' } : {}
      let client, server, response, settle
      const failure = new Promise(resolve => { settle = resolve })
      let ready
      const started = new Promise(resolve => { ready = resolve })
      const upstream = await startServer(ctx => {
        ctx.respond = false
        response = ctx.res
        if (streaming) response.write('first')
        ready()
      })
      try {
        server = await startServer(async (ctx, next) => {
          try { await next(); settle() } catch (error) { settle(error) }
        }, proxy('/', { target: 'http://127.0.0.1:' + upstream.address().port, headers: configured }))
        client = http.get({ headers, host: '127.0.0.1', port: server.address().port, agent: false })
        client.on('error', () => {})
        const incoming = once(client, 'response')
        if (!streaming) incoming.catch(() => {})
        await started
        if (streaming) {
          const [res] = await incoming
          await once(res, 'data')
        }
        const closed = once(response, 'close')
        client.destroy()
        const timer = setTimeout(() => response.end('too late'), 800)
        try { await closed } finally { clearTimeout(timer) }
        assert.ok((await failure).message.includes('Http response closed'))
        assert.strictEqual(response.finished, false)
      } finally {
        if (client) client.destroy()
        if (response) response.destroy()
        await Promise.all([closeServer(server), closeServer(upstream)])
      }
    })
  }
})
