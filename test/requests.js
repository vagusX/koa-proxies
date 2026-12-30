const assert = require('assert')
const { EventEmitter } = require('events')
const sinon = require('sinon')
const proxy = require('..')
const { startServer, closeServer, request } = require('./util')

describe('proxy request lifecycle', () => {
  let upstream, server, target

  beforeEach(async () => {
    upstream = await startServer(ctx => {
      if (ctx.path === '/partial' || ctx.path === '/empty') {
        ctx.respond = false
        ctx.res.writeHead(200, { 'content-length': '100', 'content-encoding': 'gzip' })
        ctx.res.end(ctx.path === '/partial' ? 'partial' : '')
        return
      }
      ctx.body = ctx.get('x-id') || 'none'
    })
    target = `http://127.0.0.1:${upstream.address().port}`
  })

  afterEach(async () => {
    sinon.restore()
    await Promise.all([closeServer(server), closeServer(upstream)])
  })

  it('matches global regexes consistently without changing caller state', async () => {
    const pattern = /^\/api\/(\w+)$/gi
    pattern.lastIndex = 3
    server = await startServer(proxy(pattern, params => ({
      target, headers: { 'x-id': params[0] }
    })))
    for (const id of ['one', 'two', 'three']) {
      assert.strictEqual((await request(server, '/API/' + id)).body, id)
    }
    assert.strictEqual((await request(server, '/other')).status, 404)
    const results = await Promise.all(['a', 'b', 'c'].map(id => request(server, '/api/' + id)))
    assert.deepStrictEqual(results.map(result => result.body), ['a', 'b', 'c'])
    assert.strictEqual(pattern.lastIndex, 3)
  })

  it('keeps sticky matches anchored at the start of every path', async () => {
    const pattern = /\/api/y
    server = await startServer(proxy(pattern, target))
    for (const path of ['/api', '/api', '/x/api', '/API', '/api']) {
      assert.strictEqual((await request(server, path)).status, path === '/api' ? 200 : 404)
    }
    assert.strictEqual(pattern.lastIndex, 0)
  })

  it('isolates callbacks across sequential and concurrent requests (#73)', async () => {
    server = await startServer(proxy('/users/:id', ({ id }) => ({
      target,
      events: id === 'skip' ? {} : {
        proxyReq: out => out.setHeader('x-id', id),
        proxyRes: (incoming, req, res) => res.setHeader('x-response-id', id)
      }
    })))
    async function check (id) {
      const result = await request(server, '/users/' + id)
      assert.strictEqual(result.body, id === 'skip' ? 'none' : id)
      assert.strictEqual(result.headers['x-response-id'], id === 'skip' ? undefined : id)
    }
    await check('first')
    await check('second')
    await Promise.all(['a', 'b', 'skip', 'c'].map(check))
  })

  it('calls only the current request’s error handler', async () => {
    sinon.stub(proxy.proxy, 'web').callsFake((req, res, opts, cb) => {
      cb(new Error('failed'), req, res)
    })
    server = await startServer(proxy('/users/:id', ({ id }) => ({
      target,
      events: {
        error (err, req, res) {
          assert.strictEqual(err.message, 'failed')
          res.writeHead(502).end(id)
        }
      }
    })))
    for (const id of ['first', 'second']) {
      assert.strictEqual((await request(server, '/users/' + id)).body, id)
    }
  })

  it('returns a clean 502 if upstream closes before sending any body', async () => {
    const error = sinon.spy()
    server = await startServer(proxy('/empty', { target, events: { error } }))
    const result = await request(server, '/empty')
    assert.strictEqual(result.status, 502)
    assert.strictEqual(result.headers['content-encoding'], undefined)
    sinon.assert.calledOnce(error)
  })

  it('terminates a truncated stream and reports the error only once', async () => {
    const error = sinon.spy()
    server = await startServer(proxy('/partial', { target, events: { error } }))
    await assert.rejects(request(server, '/partial'), /aborted|socket hang up|ECONNRESET/i)
    sinon.assert.calledOnce(error)
  })

  it('accepts static and dynamic string targets and structured targets', async () => {
    server = await startServer(
      proxy('/static', target),
      proxy('/dynamic', () => target),
      proxy('/object', { target: { host: '127.0.0.1', port: upstream.address().port } })
    )
    for (const path of ['/static', '/dynamic', '/object']) {
      assert.strictEqual((await request(server, path)).body, 'none')
    }
  })

  it('rejects invalid options from a callback before proxying', async () => {
    const web = sinon.stub(proxy.proxy, 'web')
    for (const value of [null, {}, '', 'ftp://example.com', 'http://[', { target: {} }, { target, forward: '' }]) {
      const middleware = proxy('/bad', () => value)
      await assert.rejects(async () => middleware({ path: '/bad', req: {}, res: {} }), TypeError)
    }
    sinon.assert.notCalled(web)
  })

  it('distinguishes network failures from timeouts even with proxyTimeout configured', async () => {
    sinon.stub(proxy.proxy, 'web').callsFake((req, res, opts, cb) => {
      const code = req.url.slice(1)
      cb(Object.assign(new Error(code), { code }), req, res)
    })
    server = await startServer(proxy('/', { target, proxyTimeout: 50 }))
    for (const [code, status] of Object.entries({
      ETIMEDOUT: 504,
      ECONNREFUSED: 503,
      ECONNRESET: 502,
      ENOTFOUND: 502,
      EAI_AGAIN: 502,
      EHOSTUNREACH: 502,
      ENETUNREACH: 502,
      EPIPE: 502,
      UNKNOWN: 500
    })) {
      assert.strictEqual((await request(server, '/' + code)).status, status)
    }
  })

  it('awaits dynamic options, including string destinations and bypasses', async () => {
    const build = sinon.spy(async ({ id }, ctx) => {
      await Promise.resolve()
      if (id === 'local') return false
      if (id === 'string') return target
      return { target, headers: { 'x-id': ctx.path } }
    })
    server = await startServer(
      proxy('/api/:id', build),
      ctx => { ctx.body = 'local' }
    )
    assert.strictEqual((await request(server, '/api/42')).body, '/api/42')
    assert.strictEqual((await request(server, '/api/string')).body, 'none')
    assert.strictEqual((await request(server, '/api/local')).body, 'local')
    assert.strictEqual((await request(server, '/miss')).body, 'local')
    sinon.assert.calledThrice(build)
  })

  it('propagates rejected options to Koa without starting a request', async () => {
    const web = sinon.stub(proxy.proxy, 'web')
    const failure = new Error('lookup failed')
    server = await startServer(async (ctx, next) => {
      try {
        await next()
      } catch (error) {
        if (error !== failure) throw error
        ctx.status = 503
      }
    }, proxy('/', async () => { throw failure }))
    assert.strictEqual((await request(server, '/api')).status, 503)
    sinon.assert.notCalled(web)
  })

  it('does not proxy after a disconnect during async lookup', async () => {
    const web = sinon.stub(proxy.proxy, 'web')
    const ctx = { path: '/', req: {}, res: { destroyed: false } }
    const middleware = proxy('/', async () => target)
    const pending = middleware(ctx)
    ctx.res.destroyed = true
    await pending
    sinon.assert.notCalled(web)
  })

  it('cleans up response listeners after close, setup errors and throwing error callbacks', async () => {
    const web = sinon.stub(proxy.proxy, 'web')
    web.onFirstCall().callsFake((req, res) => { res.emit('close') })
    web.onSecondCall().throws(new Error('setup failed'))
    web.onThirdCall().callsFake((req, res, opts, cb) => cb(new Error('upstream failed')))
    const middleware = proxy('/test', {
      target,
      rewrite: () => '/rewritten',
      events: { error: cause => { throw new Error('handler saw ' + cause.message) } }
    })
    for (const expected of [/closed while proxying \/test/, /setup failed/, /handler saw upstream failed/]) {
      const res = new EventEmitter()
      await assert.rejects(middleware({ path: '/test', req: { url: '/test' }, res }), expected)
      assert.strictEqual(res.listenerCount('close'), 0)
      assert.strictEqual(res.listenerCount('finish'), 0)
    }
  })

  it('preserves forward-only options and logs socket targets', async () => {
    const log = sinon.stub(console, 'log')
    const forward = { socketPath: '/tmp/test.sock' }
    const web = sinon.stub(proxy.proxy, 'web').callsFake((req, res) => res.end())
    server = await startServer(proxy('/', { forward, logs: true }))
    await request(server, '/test')
    sinon.assert.calledOnce(web)
    assert.strictEqual(web.firstCall.args[2].forward, forward)
    sinon.assert.calledOnce(log)
    assert.strictEqual(log.firstCall.args[4], 'unix:/tmp/test.sock:/test')
  })

  it('still forwards when building a log entry fails', async () => {
    const common = require('http-proxy/lib/http-proxy/common')
    sinon.stub(common, 'setupOutgoing').throws(new Error('logging failed'))
    const warning = sinon.stub(console, 'error')
    const log = sinon.stub(console, 'log')
    const web = sinon.stub(proxy.proxy, 'web').callsFake((req, res) => res.end())
    server = await startServer(proxy('/', { target, logs: true }))
    await request(server, '/test')
    sinon.assert.calledOnce(web)
    sinon.assert.calledOnce(warning)
    assert.strictEqual(log.firstCall.args[4], target)
  })
})
