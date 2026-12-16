/**
 * Boundary, error-handling, and proxy-option tests.
 * These cases extend test/test.js; they do not replace it.
 */
const { EventEmitter } = require('events')
const chai = require('chai')
const sinon = require('sinon')

const proxy = require('..')

const { startServer, closeServer, request } = require('./util')

const expect = chai.expect
const CONCURRENT_REQUESTS = 24
const LOGGING_ERROR = 'Error occurs when logging. Please check if target is a valid URL.'
const BASIC_AUTHORIZATION = `Basic ${Buffer.from('user:pass').toString('base64')}`

describe('proxy quality', () => {
  let server
  let targetServer
  let targetUrl

  beforeEach(async () => {
    targetServer = await startServer(echoUpstream)
    targetUrl = `http://127.0.0.1:${targetServer.address().port}`
  })

  afterEach(async () => {
    sinon.restore()
    await Promise.all([closeServer(server), closeServer(targetServer)])
  })

  describe('boundary conditions', () => {
    it('matches loosely and ignores a non-function rewrite', async () => {
      server = await startServer(
        proxy('/octocat', {
          target: targetUrl,
          rewrite: '/nope'
        }),
        async ctx => {
          ctx.status = 404
          ctx.body = { missed: ctx.path }
        }
      )

      // http-proxy collapses repeated slashes, so a matched "//" is still proxied.
      const cases = [
        ['/octocat', 200, '/octocat'],
        ['/OCTOCAT', 200, '/OCTOCAT'],
        ['/octocat/', 200, '/octocat/'],
        ['/octocat/extra', 200, '/octocat/extra'],
        ['/octocat//extra', 200, '/octocat/extra'],
        ['/octocats', 404],
        ['/cat', 404]
      ]
      for (let i = 0; i < cases.length; i++) {
        const [path, status, upstreamPath] = cases[i]
        const ret = await request(server, path)
        expect(ret.status, path).to.equal(status)
        if (status === 200) {
          expect(ret.body.path, path).to.equal(upstreamPath)
        } else {
          expect(ret.body, path).to.eql({ missed: path })
        }
      }
    })

    it('proxies every path from the root pattern', async () => {
      server = await startServer(
        proxy('/', { target: targetUrl }),
        async ctx => {
          ctx.body = { local: ctx.path }
        }
      )

      const root = await request(server, '/')
      const nested = await request(server, '/health/ready')
      expect(root.status).to.equal(200)
      expect(root.body.path).to.equal('/')
      expect(root.body.local).to.equal(undefined)
      expect(nested.body.path).to.equal('/health/ready')
      expect(nested.body.local).to.equal(undefined)
    })

    it('proxies every path from an empty pattern', async () => {
      server = await startServer(
        proxy('', { target: targetUrl }),
        async ctx => {
          ctx.body = { local: true }
        }
      )

      const ret = await request(server, '/health')
      expect(ret.status).to.equal(200)
      expect(ret.body.path).to.equal('/health')
      expect(ret.body.local).to.equal(undefined)
    })

    it('respects the case sensitivity of a regular expression path', async () => {
      server = await startServer(
        proxy(/^\/api\/v\d+$/, { target: targetUrl }),
        async ctx => {
          ctx.body = { missed: ctx.path }
        }
      )

      const matched = await request(server, '/api/v2')
      const extra = await request(server, '/api/v2/extra')
      const upper = await request(server, '/API/v2')
      expect(matched.status).to.equal(200)
      expect(matched.body.path).to.equal('/api/v2')
      expect(extra.body).to.eql({ missed: '/api/v2/extra' })
      expect(upper.body).to.eql({ missed: '/API/v2' })
    })

    it('matches an array of strings and regular expressions', async () => {
      const seen = []
      server = await startServer(
        proxy(['/alpha', '/beta/:id', /^\/legacy\/(\d+)$/], params => {
          seen.push(params)
          return { target: targetUrl }
        }),
        async ctx => {
          ctx.body = { missed: ctx.path }
        }
      )

      const alpha = await request(server, '/ALPHA')
      const beta = await request(server, '/beta/a%2Fb')
      const legacy = await request(server, '/legacy/15')
      const missed = await request(server, '/alphabetical')
      expect(alpha.body.path).to.equal('/ALPHA')
      expect(beta.body.path).to.equal('/beta/a%2Fb')
      expect(legacy.body.path).to.equal('/legacy/15')
      expect(missed.body).to.eql({ missed: '/alphabetical' })
      expect(seen).to.eql([{}, { id: 'a/b' }, { 0: '15' }])
    })

    it('decodes path parameters before building proxy options', async () => {
      let seen
      server = await startServer(proxy('/item/:name', params => {
        seen = params.name
        return {
          target: targetUrl,
          rewrite: () => '/landed'
        }
      }))

      const ret = await request(server, '/item/%E4%BD%A0%E5%A5%BD')
      expect(ret.status).to.equal(200)
      expect(seen).to.equal('你好')
      expect(ret.body.path).to.equal('/landed')
    })

    it('preserves the query string when a rewrite keeps it', async () => {
      server = await startServer(proxy('/octocat', {
        target: targetUrl,
        rewrite: path => path.replace(/^\/octocat/, '/renamed')
      }))

      const ret = await request(server, '/octocat?x=1&y=2')
      expect(ret.status).to.equal(200)
      expect(ret.body.url).to.equal('/renamed?x=1&y=2')
    })

    it('calls a static options function with an empty params object', async () => {
      function buildOptions (params, ctx) {
        expect(this).to.equal(buildOptions)
        expect(params).to.eql({})
        expect(ctx.path).to.equal('/static')
        return { target: targetUrl }
      }

      server = await startServer(proxy('/static', buildOptions))
      const ret = await request(server, '/static')
      expect(ret.status).to.equal(200)
      expect(ret.body.path).to.equal('/static')
    })

    it('does not proxy when the path misses or options return false', async () => {
      const web = sinon.spy(proxy.proxy, 'web')
      server = await startServer(
        proxy('/secret', () => false),
        async ctx => {
          ctx.body = { bypassed: ctx.path }
        }
      )

      const missed = await request(server, '/other')
      const bypassed = await request(server, '/secret')
      expect(missed.body).to.eql({ bypassed: '/other' })
      expect(bypassed.body).to.eql({ bypassed: '/secret' })
      sinon.assert.notCalled(web)
    })
  })

  describe('error handling', () => {
    it('rejects when the response closes and cites the original path', async () => {
      sinon.stub(proxy.proxy, 'web').callsFake((req, res) => {
        res.emit('close')
      })
      const middleware = proxy('/closing', {
        target: targetUrl,
        rewrite: () => '/rewritten'
      })
      const req = { url: '/closing?x=1', method: 'GET', headers: {} }
      const ctx = { path: '/closing', req, res: new EventEmitter() }
      let nextCalled = false
      let thrown

      try {
        await middleware(ctx, () => {
          nextCalled = true
        })
      } catch (error) {
        thrown = error
      }

      expect(thrown).to.be.an('error')
      expect(thrown.message).to.equal('Http response closed while proxying /closing?x=1')
      expect(req.oldPath).to.equal('/closing?x=1')
      expect(req.url).to.equal('/rewritten')
      expect(nextCalled).to.equal(false)
    })

    it('maps an unknown proxy error code to 500', async () => {
      const onError = sinon.spy()
      sinon.stub(proxy.proxy, 'web').callsFake((req, res, options, callback) => {
        callback(Object.assign(new Error('unreachable'), { code: 'EHOSTUNREACH' }))
      })
      server = await startServer(proxy('/down', {
        target: targetUrl,
        events: { error: onError }
      }))

      const ret = await request(server, '/down')
      expect(ret.status).to.equal(500)
      sinon.assert.calledOnce(onError)
      expect(onError.firstCall.args[0].code).to.equal('EHOSTUNREACH')
    })

    it('maps a proxy error without a code to 500', async () => {
      sinon.stub(proxy.proxy, 'web').callsFake((req, res, options, callback) => {
        callback(new Error('boom'))
      })
      server = await startServer(proxy('/down', { target: targetUrl }))

      const ret = await request(server, '/down')
      expect(ret.status).to.equal(500)
      expect(ret.body).to.equal('Internal Server Error')
    })

    it('keeps the status map when the error handler is not a function', async () => {
      sinon.stub(proxy.proxy, 'web').callsFake((req, res, options, callback) => {
        callback(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }))
      })
      server = await startServer(proxy('/down', {
        target: targetUrl,
        events: { error: null }
      }))

      const ret = await request(server, '/down')
      expect(ret.status).to.equal(503)
    })

    it('returns 500 when the options function throws', async () => {
      server = await startServer(
        silenceKoaErrors,
        proxy('/boom', () => {
          throw new Error('options failed')
        }),
        async ctx => {
          ctx.body = { reached: true }
        }
      )

      const ret = await request(server, '/boom')
      expect(ret.status).to.equal(500)
      expect(ret.body).to.equal('Internal Server Error')
    })

    it('does not treat null as a bypass', async () => {
      server = await startServer(
        silenceKoaErrors,
        proxy('/maybe', () => null),
        async ctx => {
          ctx.body = { reached: true }
        }
      )

      const ret = await request(server, '/maybe')
      expect(ret.status).to.equal(500)
      expect(ret.body).to.equal('Internal Server Error')
    })

    it('returns 400 when a path parameter cannot be decoded', async () => {
      server = await startServer(proxy('/item/:name', { target: targetUrl }))

      const invalidUtf8 = await request(server, '/item/%E0%A4%A')
      const barePercent = await request(server, '/item/%')
      expect(invalidUtf8.status).to.equal(400)
      expect(invalidUtf8.body).to.equal('failed to decode param "%E0%A4%A"')
      expect(barePercent.status).to.equal(400)
      expect(barePercent.body).to.equal('failed to decode param "%"')
    })

    it('logs a fallback when the target is empty', async () => {
      const errorSpy = sinon.spy(console, 'error')
      const logSpy = sinon.spy(console, 'log')
      sinon.stub(proxy.proxy, 'web').callsFake((req, res, options, callback) => {
        callback(Object.assign(new Error('missing target'), { code: 'ECONNREFUSED' }))
      })
      server = await startServer(proxy('/empty-target', {
        target: '',
        logs: true
      }))

      const ret = await request(server, '/empty-target')
      expect(ret.status).to.equal(503)
      sinon.assert.calledWith(errorSpy, LOGGING_ERROR)
      sinon.assert.calledWith(
        logSpy,
        '%s - %s %s proxy to -> %s',
        sinon.match.string,
        'GET',
        '/empty-target',
        ''
      )
    })

    it('logs a fallback when the target is omitted', async () => {
      const errorSpy = sinon.spy(console, 'error')
      const logSpy = sinon.spy(console, 'log')
      sinon.stub(proxy.proxy, 'web').callsFake((req, res, options, callback) => {
        callback(new Error('missing target'))
      })
      server = await startServer(proxy('/missing', { logs: true }))

      const ret = await request(server, '/missing')
      expect(ret.status).to.equal(500)
      sinon.assert.calledWith(errorSpy, LOGGING_ERROR)
      sinon.assert.calledWith(
        logSpy,
        '%s - %s %s proxy to -> %s',
        sinon.match.string,
        'GET',
        '/missing',
        'undefined'
      )
    })
  })

  describe('configuration combinations', () => {
    it('forwards auth, custom headers, and x-forwarded headers with changeOrigin', async () => {
      server = await startServer(proxy('/combo', {
        target: targetUrl,
        changeOrigin: true,
        xfwd: true,
        auth: 'user:pass',
        headers: { 'x-from-proxy': 'yes' }
      }))

      const ret = await request(server, '/combo')
      const proxyHost = `127.0.0.1:${server.address().port}`
      expect(ret.status).to.equal(200)
      expect(ret.body.host).to.equal(`127.0.0.1:${targetServer.address().port}`)
      expect(ret.body.headers.authorization).to.equal(BASIC_AUTHORIZATION)
      expect(ret.body.headers['x-from-proxy']).to.equal('yes')
      expect(ret.body.headers['x-forwarded-for']).to.equal('127.0.0.1')
      expect(ret.body.headers['x-forwarded-proto']).to.equal('http')
      expect(ret.body.headers['x-forwarded-host']).to.equal(proxyHost)
      expect(ret.body.headers['x-forwarded-port']).to.equal(String(server.address().port))
    })

    it('keeps the incoming host and skips logging when those options say so', async () => {
      const logSpy = sinon.spy(console, 'log')
      server = await startServer(proxy('/keep', {
        target: targetUrl,
        changeOrigin: false,
        logs: false
      }))

      const ret = await request(server, '/keep')
      expect(ret.body.host).to.equal(`127.0.0.1:${server.address().port}`)
      sinon.assert.notCalled(logSpy)
    })

    it('drops the incoming path and query when ignorePath is set', async () => {
      server = await startServer(proxy('/ignored', {
        target: `${targetUrl}/users/octocat`,
        ignorePath: true
      }))

      const ret = await request(server, '/ignored/extra?x=1')
      expect(ret.status).to.equal(200)
      expect(ret.body.url).to.equal('/users/octocat')
    })

    it('keeps the request path when prependPath is false', async () => {
      server = await startServer(proxy('/octocat', {
        target: `${targetUrl}/users`,
        prependPath: false
      }))

      const ret = await request(server, '/octocat?x=1')
      expect(ret.body.url).to.equal('/octocat?x=1')
    })

    it('rewrites cookie domain and path on the response', async () => {
      server = await startServer(proxy('/set-cookie', {
        target: targetUrl,
        cookieDomainRewrite: 'proxied.test',
        cookiePathRewrite: '/rewritten'
      }))

      const ret = await request(server, '/set-cookie')
      expect(ret.status).to.equal(200)
      expect(ret.headers['set-cookie']).to.eql([
        'session=1; Domain=proxied.test; Path=/rewritten'
      ])
    })

    it('combines rewrite, a custom logger, and proxy lifecycle events', async () => {
      const proxyReq = sinon.spy()
      const proxyRes = sinon.spy()
      const onError = sinon.spy()
      const logs = sinon.spy()
      let rewritten
      server = await startServer(proxy('/combo/:name', params => ({
        target: targetUrl,
        changeOrigin: true,
        rewrite: (path, ctx) => {
          rewritten = { path, requestPath: ctx.path, name: params.name }
          return `/echo/${params.name}`
        },
        logs,
        events: {
          error: onError,
          proxyReq,
          proxyRes
        }
      })))

      const ret = await request(server, '/combo/ada?x=1')
      expect(ret.status).to.equal(200)
      expect(ret.body.path).to.equal('/echo/ada')
      expect(ret.body.url).to.equal('/echo/ada')
      expect(rewritten).to.eql({
        path: '/combo/ada?x=1',
        requestPath: '/combo/ada',
        name: 'ada'
      })
      sinon.assert.calledOnce(logs)
      expect(logs.firstCall.args[0].path).to.equal('/echo/ada')
      expect(logs.firstCall.args[0].req.oldPath).to.equal('/combo/ada?x=1')
      expect(logs.firstCall.args[1]).to.equal(targetUrl)
      sinon.assert.calledOnce(proxyReq)
      sinon.assert.calledOnce(proxyRes)
      sinon.assert.notCalled(onError)
    })

    it('keeps the first event handler registered for a middleware', async () => {
      const calls = []
      let generation = 0
      server = await startServer(proxy('/sticky', () => {
        generation += 1
        const current = generation
        return {
          target: targetUrl,
          events: {
            proxyReq: () => calls.push(current)
          }
        }
      }))

      const first = await request(server, '/sticky')
      const second = await request(server, '/sticky')
      expect(first.status).to.equal(200)
      expect(second.status).to.equal(200)
      expect(calls).to.eql([1, 1])
    })

    it('forwards a POST body and answers HEAD', async () => {
      server = await startServer(proxy('/echo', { target: targetUrl }))

      const post = await request(server, '/echo', {
        method: 'POST',
        body: { hello: 'world' }
      })
      const head = await request(server, '/echo', { method: 'HEAD' })
      expect(post.status).to.equal(200)
      expect(post.body.method).to.equal('POST')
      expect(post.body.rawBody).to.equal('{"hello":"world"}')
      expect(head.status).to.equal(200)
      expect(head.headers['x-method']).to.equal('HEAD')
      expect(head.body).to.equal('')
    })

    it('falls through a false options result to another proxy', async () => {
      server = await startServer(
        proxy('/files/:name', params => {
          if (params.name === 'secret') return false
          return {
            target: targetUrl,
            rewrite: () => `/open/${params.name}`
          }
        }),
        proxy('/files/secret', {
          target: targetUrl,
          rewrite: () => '/hidden'
        })
      )

      const open = await request(server, '/files/public')
      const hidden = await request(server, '/files/secret')
      expect(open.body.path).to.equal('/open/public')
      expect(hidden.body.path).to.equal('/hidden')
    })
  })

  describe('concurrent requests', () => {
    it('keeps parallel proxied and local responses distinct', async () => {
      server = await startServer(
        proxy('/job/:id', params => ({
          target: targetUrl,
          rewrite: () => `/job/${params.id}`
        })),
        async ctx => {
          ctx.body = { local: ctx.path }
        }
      )

      const results = await Promise.all(Array.from({ length: CONCURRENT_REQUESTS }, (_, index) => {
        const proxied = index % 2 === 0
        const path = proxied ? `/job/${index}` : `/local/${index}`
        return request(server, path).then(ret => ({ proxied, path, ret }))
      }))

      expect(results).to.have.lengthOf(CONCURRENT_REQUESTS)
      results.forEach(({ proxied, path, ret }) => {
        expect(ret.status, path).to.equal(200)
        if (proxied) {
          expect(ret.body.path, path).to.equal(path)
        } else {
          expect(ret.body, path).to.eql({ local: path })
        }
      })
    })
  })
})

function silenceKoaErrors (ctx, next) {
  ctx.app.silent = true
  return next()
}

function echoUpstream (ctx) {
  if (ctx.path === '/set-cookie') {
    ctx.set('Set-Cookie', 'session=1; Domain=example.com; Path=/app')
    ctx.body = 'ok'
    return undefined
  }
  return readRawBody(ctx.req).then(rawBody => {
    ctx.set('x-method', ctx.method)
    ctx.body = {
      path: ctx.path,
      url: ctx.url,
      host: ctx.host,
      method: ctx.method,
      headers: ctx.headers,
      rawBody
    }
  })
}

function readRawBody (req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString()))
    req.on('error', reject)
  })
}
