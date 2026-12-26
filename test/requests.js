const assert = require('assert')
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
      events: { error: (err, req, res) => res.writeHead(502).end(id) }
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
      await assert.rejects(async () => middleware({ path: '/bad' }), TypeError)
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
})
