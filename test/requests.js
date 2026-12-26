const assert = require('assert')
const sinon = require('sinon')
const proxy = require('..')
const { startServer, closeServer, request } = require('./util')

describe('proxy request lifecycle', () => {
  let upstream, server, target

  beforeEach(async () => {
    upstream = await startServer(ctx => {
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
})
