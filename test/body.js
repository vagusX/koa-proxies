const assert = require('assert')
const proxy = require('..')
const { startServer, closeServer, request } = require('./util')

describe('forwarding a parsed body', () => {
  let server, upstream, target
  beforeEach(async () => {
    upstream = await startServer(async ctx => {
      const chunks = []
      for await (const chunk of ctx.req) chunks.push(chunk)
      ctx.body = { raw: Buffer.concat(chunks).toString(), length: ctx.get('content-length') }
    })
    target = 'http://127.0.0.1:' + upstream.address().port
  })
  afterEach(async () => Promise.all([closeServer(server), closeServer(upstream)]))

  for (const [type, value, expected] of [
    ['application/json', { name: '你好' }, '{"name":"你好"}'],
    ['application/x-www-form-urlencoded', { q: ['a b', 'c'] }, 'q=a+b&q=c'],
    ['text/plain', 'custom', 'custom'],
    ['application/octet-stream', Buffer.from('bytes'), 'bytes']
  ]) {
    it('rebuilds PATCH ' + type + ' and recalculates the byte length', async () => {
      server = await startServer(async (ctx, next) => {
        for await (const chunk of ctx.req) assert.ok(chunk.length)
        ctx.req.headers['content-type'] = type
        ctx.request.body = value
        await next()
      }, proxy('/', { target, body: async ctx => ctx.request.body }))
      const result = await request(server, '/', { method: 'PATCH', body: {} })
      assert.deepStrictEqual(result.body, { raw: expected, length: String(Buffer.byteLength(expected)) })
    })
  }

  for (const type of ['application/json', 'multipart/form-data']) {
    it('rejects an exhausted ' + type + ' stream without replacement data', async () => {
      server = await startServer(async (ctx, next) => {
        for await (const chunk of ctx.req) assert.ok(chunk.length)
        ctx.req.headers['content-type'] = type
        try { await next() } catch (error) { ctx.body = error.message }
      }, proxy('/', { target, body: () => undefined }))
      const result = await request(server, '/', { method: 'POST', body: {} })
      assert.ok(/already consumed/.test(result.body))
    })
  }

  it('preserves incoming framing headers for later middleware', async () => {
    let headers
    server = await startServer(async (ctx, next) => {
      for await (const chunk of ctx.req) assert.ok(chunk.length)
      await next()
      headers = ctx.req.headers
    }, proxy('/', { target, body: () => ({ longer: true }) }))
    const result = await request(server, '/', { method: 'POST', body: {} })
    assert.strictEqual(result.body.length, '15')
    assert.strictEqual(headers['content-length'], '2')
  })

  it('preserves the original stream when the hook declines', async () => {
    server = await startServer(proxy('/', { target, body: () => undefined }))
    assert.strictEqual((await request(server, '/', { method: 'POST', body: {} })).body.raw, '{}')
  })

  it('encodes an object without a content type as JSON', async () => {
    server = await startServer(async (ctx, next) => {
      for await (const chunk of ctx.req) assert.ok(chunk.length)
      delete ctx.req.headers['content-type']
      await next()
    }, proxy('/', { target, body: () => ({ value: false }) }))
    assert.strictEqual((await request(server, '/', { method: 'PUT', body: {} })).body.raw, '{"value":false}')
  })

  it('leaves multipart on the original stream', async () => {
    server = await startServer(async (ctx, next) => {
      ctx.req.headers['content-type'] = 'multipart/form-data; boundary=foo'
      await next()
    }, proxy('/', { target, body: () => { throw new Error('unexpected read') } }))
    assert.strictEqual((await request(server, '/', { method: 'POST', body: {} })).body.raw, '{}')
  })
})
