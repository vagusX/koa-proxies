const assert = require('assert')
const zlib = require('zlib')
const proxy = require('..')
const { startServer, closeServer, request } = require('./util')

describe('response transformation', () => {
  let server, upstream
  async function start (middleware, opts) {
    upstream = await startServer(middleware)
    server = await startServer(proxy('/', {
      target: 'http://127.0.0.1:' + upstream.address().port, ...opts
    }))
  }
  afterEach(async () => Promise.all([closeServer(server), closeServer(upstream)]))

  for (const [encoding, compress] of [
    ['identity', Buffer.from], ['gzip', zlib.gzipSync], ['deflate', zlib.deflateSync], ['br', zlib.brotliCompressSync]
  ]) {
    it('decodes ' + encoding + ', preserves status and rewrites metadata', async () => {
      await start(ctx => {
        ctx.status = 201
        ctx.set('content-encoding', encoding)
        ctx.set('etag', '"stale"')
        ctx.set('content-digest', 'stale')
        ctx.set('repr-digest', 'stale')
        ctx.body = compress('hello')
      }, {
        transformResponse: async (data, upstream, ctx) => data.toString() + ctx.path + '你好'
      })
      const result = await request(server, '/test')
      assert.strictEqual(result.status, 201)
      assert.strictEqual(result.body, 'hello/test你好')
      assert.strictEqual(result.headers['content-length'], String(Buffer.byteLength(result.body)))
      assert.strictEqual(result.headers['content-encoding'], undefined)
      assert.strictEqual(result.headers.etag, undefined)
      assert.strictEqual(result.headers['content-digest'], undefined)
      assert.strictEqual(result.headers['repr-digest'], undefined)
    })
  }

  it('streams SSE without invoking the transform', async () => {
    await start(ctx => {
      ctx.type = 'text/event-stream'
      ctx.body = 'data: hello\n\n'
    }, { transformResponse: () => 'unexpected' })
    assert.strictEqual((await request(server, '/')).body, 'data: hello\n\n')
  })

  it('enforces the limit after decompression', async () => {
    await start(ctx => {
      ctx.set('content-encoding', 'gzip')
      ctx.body = zlib.gzipSync(Buffer.alloc(4096))
    }, { maxResponseBytes: 128, transformResponse: () => 'unexpected' })
    assert.strictEqual((await request(server, '/')).status, 502)
  })

  it('honors a client no-transform request', async () => {
    await start(ctx => { ctx.body = 'original' }, { transformResponse: () => 'unexpected' })
    const result = await request(server, '/', { headers: { 'cache-control': 'no-transform' } })
    assert.strictEqual(result.body, 'original')
  })

  it('rejects conflicting response options before contacting the upstream', async () => {
    const middleware = proxy('/', {
      target: 'http://localhost',
      selfHandleResponse: true,
      transformResponse: data => data
    })
    await assert.rejects(middleware({ path: '/', req: {}, res: {} }), /Invalid transformResponse options/)
  })

  it('rejects an invalid return value', async () => {
    await start(ctx => { ctx.body = 'ok' }, { transformResponse: () => null })
    assert.strictEqual((await request(server, '/')).status, 502)
  })

  for (const [name, headers] of [
    ['no-transform', { 'Cache-Control': 'public, No-Transform, max-age=60' }],
    ['content range', { 'Content-Range': 'bytes */100' }],
    ['attachment', { 'Content-Disposition': 'attachment; filename="file"' }],
    ['unknown encoding', { 'Content-Encoding': 'custom' }],
    ['declared size over the limit', {}]
  ]) {
    it('streams ' + name + ' unchanged', async () => {
      await start(ctx => {
        ctx.set(headers)
        ctx.body = 'original'
      }, { maxResponseBytes: name === 'declared size over the limit' ? 2 : 128, transformResponse: () => 'unexpected' })
      assert.strictEqual((await request(server, '/')).body, 'original')
    })
  }

  it('reports callback rejections as gateway failures', async () => {
    await start(ctx => { ctx.body = 'ok' }, {
      transformResponse: async () => { throw new Error('cannot transform') }
    })
    assert.strictEqual((await request(server, '/')).status, 502)
  })
})
