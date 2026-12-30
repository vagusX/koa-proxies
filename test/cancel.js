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

  for (const streaming of [false, true]) {
    it('closes the upstream ' + (streaming ? 'mid-stream' : 'while waiting for headers'), async () => {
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
        }, proxy('/', 'http://127.0.0.1:' + upstream.address().port))
        client = http.get({ host: '127.0.0.1', port: server.address().port, agent: false })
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
        await closed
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
