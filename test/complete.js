const assert = require('assert')
const http = require('http')
const { once } = require('events')
const proxy = require('..')
const { startServer, closeServer, request } = require('./util')

describe('completion metrics', () => {
  let upstream, server, target, results
  beforeEach(async () => {
    results = []
    upstream = await startServer(ctx => {
      if (ctx.path === '/slow') ctx.respond = false
      else ctx.body = '✓'
    })
    target = 'http://127.0.0.1:' + upstream.address().port
  })
  afterEach(() => Promise.all([closeServer(server), closeServer(upstream)]))

  it('reports timings, rewritten destination and byte length per request', async () => {
    server = await startServer(proxy('/api', {
      target,
      rewrite: path => path.slice(4),
      onComplete: (result, ctx) => results.push([result, ctx.method])
    }))
    await Promise.all(['/api/a', '/api/b', '/local'].map(path => request(server, path)))
    assert.strictEqual(results.length, 2)
    for (const [result, method] of results) {
      assert.strictEqual(method, 'GET')
      assert.strictEqual(result.targetUrl, target + result.originalUrl.slice(4))
      assert.strictEqual(result.bytesReceived, 3)
      assert.strictEqual(result.statusCode, 200)
      assert.strictEqual(result.outcome, 'success')
      assert.ok(result.duration >= result.upstreamDuration)
    }
  })

  it('reports the non-default port on structured targets', async () => {
    const port = upstream.address().port
    server = await startServer(proxy('/', {
      target: { protocol: 'http:', hostname: '127.0.0.1', port },
      onComplete: result => results.push(result)
    }))
    await request(server, '/article?q=1')
    assert.strictEqual(results[0].targetUrl, target + '/article?q=1')
  })

  it('reports a timeout once even if the observer rejects', async () => {
    let observed
    server = await startServer(async (ctx, next) => {
      ctx.app.silent = true
      ctx.app.once('error', error => { observed = error })
      await next()
    }, proxy('/', {
      target,
      proxyTimeout: 40,
      async onComplete (result) {
        results.push(result)
        throw new Error('observer failed')
      }
    }))
    assert.strictEqual((await request(server, '/slow')).status, 504)
    assert.strictEqual(observed.message, 'observer failed')
    assert.strictEqual(results.length, 1)
    assert.strictEqual(results[0].outcome, 'timeout')
    assert.strictEqual(results[0].statusCode, 504)
    assert.ok(results[0].error)
  })

  it('isolates synchronous observer failures on a connection error', async () => {
    await closeServer(upstream)
    let observed
    server = await startServer(async (ctx, next) => {
      ctx.app.silent = true
      ctx.app.once('error', error => { observed = error })
      await next()
    }, proxy('/', {
      target,
      onComplete (result) {
        results.push(result)
        throw new Error('sync failure')
      }
    }))
    assert.strictEqual((await request(server, '/')).status, 503)
    assert.strictEqual(observed.message, 'sync failure')
    assert.strictEqual(results[0].outcome, 'error')
  })

  it('reports client disconnects during streaming', async () => {
    let complete
    const done = new Promise(resolve => { complete = resolve })
    let response
    const stream = await startServer(ctx => {
      ctx.respond = false
      response = ctx.res
      ctx.res.write('partial')
    })
    try {
      server = await startServer(async (ctx, next) => {
        try { await next() } catch (err) { results.push(err) }
      }, proxy('/', { target: 'http://127.0.0.1:' + stream.address().port, onComplete: complete }))
      const client = http.get({ host: '127.0.0.1', port: server.address().port, agent: false })
      const [res] = await once(client, 'response')
      await once(res, 'data')
      client.destroy()
      assert.strictEqual((await done).outcome, 'aborted')
    } finally {
      if (response) response.destroy()
      await closeServer(stream)
    }
  })
})
