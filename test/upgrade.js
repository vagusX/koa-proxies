const assert = require('assert')
const http = require('http')
const { once } = require('events')
const { PassThrough } = require('stream')
const Koa = require('koa')
const sinon = require('sinon')
const WebSocket = require('ws')
const proxy = require('..')
const { startServer, closeServer, request } = require('./util')

describe('WebSocket upgrades', () => {
  let upstream, server, target, backend, clients

  beforeEach(async () => {
    clients = []
    upstream = await startServer(ctx => { ctx.body = 'http' })
    target = 'ws://127.0.0.1:' + upstream.address().port
    backend = new WebSocket.Server({ server: upstream })
    backend.on('connection', (ws, req) => {
      ws.on('message', (data, binary) => ws.send(data, { binary }))
      ws.send(JSON.stringify({ url: req.url, host: req.headers.host, id: req.headers['x-id'] }))
    })
  })

  afterEach(async () => {
    sinon.restore()
    for (const ws of clients) ws.terminate()
    for (const ws of backend.clients) ws.terminate()
    backend.close()
    await Promise.all([closeServer(server), closeServer(upstream)])
  })

  function connect (path) {
    const ws = new WebSocket('ws://127.0.0.1:' + server.address().port + path, { handshakeTimeout: 1000 })
    clients.push(ws)
    return ws
  }

  async function greeting (ws) {
    const [data] = await once(ws, 'message')
    return JSON.parse(data.toString())
  }

  async function expectRejection (path, status) {
    const ws = connect(path)
    await assert.rejects(once(ws, 'open'), new RegExp('Unexpected server response: ' + status))
  }

  it('rewrites paths with query strings and relays text and binary frames', async () => {
    const route = proxy('/socket', {
      target: target + '/base',
      ws: true,
      changeOrigin: true,
      rewrite: (path, ctx) => path.replace('/socket', '/' + ctx.get('upgrade').toLowerCase())
    })
    server = await startServer(route, ctx => { ctx.body = 'local' })
    server.on('upgrade', route.upgrade)
    assert.strictEqual((await request(server, '/socket')).body, 'local')
    const ws = connect('/socket/room?x=1')
    assert.deepStrictEqual(await greeting(ws), {
      url: '/base/websocket/room?x=1', host: new URL(target).host
    })
    for (const payload of ['hello', Buffer.from([0, 255, 123])]) {
      const reply = once(ws, 'message')
      ws.send(payload)
      const [data, binary] = await reply
      assert.strictEqual(binary, Buffer.isBuffer(payload))
      assert.deepStrictEqual(data, Buffer.from(payload))
    }
    const closed = once(ws, 'close')
    ws.close(1000)
    assert.strictEqual((await closed)[0], 1000)
  })

  it('routes upgrades in order with async bypass and request-scoped events', async () => {
    const app = new Koa()
    app.context.prefix = 'room-'
    const skip = proxy('/', async () => false)
    const disabled = proxy('/', { target: 'http://127.0.0.1:1' })
    const rooms = proxy(/^\/room\/(\w+)$/g, async (params, ctx) => ({
      target: target.replace('ws:', 'http:'),
      ws: true,
      events: {
        proxyReqWs (outgoing) { outgoing.setHeader('x-id', ctx.prefix + params[0]) }
      }
    }))
    const fallback = proxy('/other', { ws: true, target })
    server = await startServer()
    server.on('upgrade', proxy.upgrade(app, skip, disabled, rooms, fallback))
    const results = await Promise.all(['one', 'two', 'three'].map(id => greeting(connect('/room/' + id))))
    assert.deepStrictEqual(results.map(r => r.id), ['room-one', 'room-two', 'room-three'])
    assert.strictEqual((await greeting(connect('/other'))).url, '/other')
    await expectRejection('/missing', 404)
  })

  it('pairs open and close hooks by request across concurrent connections', async () => {
    const events = []
    let finish
    const closed = new Promise(resolve => { finish = resolve })
    const route = proxy('/rooms/:id', ({ id }) => ({
      ws: true,
      target,
      events: {
        wsOpen (upstream, req, socket) {
          events.push({ id, upstream, req, socket, open: true })
        },
        wsClose (upstream, req, socket) {
          events.push({ id, upstream, req, socket, open: false })
          if (events.length === 4) finish()
        }
      }
    }))
    server = await startServer()
    server.on('upgrade', route.upgrade)
    const first = connect('/rooms/a')
    const second = connect('/rooms/b')
    await Promise.all([greeting(first), greeting(second)])
    second.terminate()
    first.close()
    await closed
    for (const id of ['a', 'b']) {
      const pair = events.filter(event => event.id === id)
      assert.deepStrictEqual(pair.map(event => event.open), [true, false])
      assert.strictEqual(pair[0].req.url, '/rooms/' + id)
      for (const key of ['upstream', 'req', 'socket']) assert.strictEqual(pair[0][key], pair[1][key])
    }
  })

  it('reports an open hook rejection once and safely closes the tunnel', async () => {
    const errors = []
    let finish
    const closed = new Promise(resolve => { finish = resolve })
    const route = proxy('/', {
      ws: true,
      target,
      events: {
        async wsOpen () { throw new Error('observer') },
        wsError (error) { errors.push(error.message) },
        wsClose () {
          finish()
          throw new Error('already closed')
        }
      }
    })
    server = await startServer()
    server.on('upgrade', route.upgrade)
    const client = connect('/')
    client.on('error', () => {})
    await closed
    assert.deepStrictEqual(errors, ['observer'])
  })

  it('contains a rejected async wsError after a failed open', async () => {
    let closed
    const done = new Promise(resolve => { closed = resolve })
    const errors = []
    const route = proxy('/', {
      ws: true,
      target,
      events: {
        wsOpen () { throw new Error('open failed') },
        async wsError (error) {
          errors.push(error.message)
          throw new Error('observer failed')
        },
        wsClose: () => closed()
      }
    })
    server = await startServer()
    server.on('upgrade', route.upgrade)
    connect('/').on('error', () => {})
    await done
    assert.deepStrictEqual(errors, ['open failed'])
  })

  it('rejects unauthorized upgrades before calling the proxy', async () => {
    const ws = sinon.spy(proxy.proxy, 'ws')
    const route = proxy('/', async (params, ctx) => { ctx.throw(403) })
    server = await startServer()
    server.on('upgrade', route.upgrade)
    await expectRejection('/private', 403)
    sinon.assert.notCalled(ws)
  })

  it('maps refused connections to 503 and reports the original error once', async () => {
    const wsError = sinon.spy()
    const route = proxy('/', { target, ws: true, events: { wsError } })
    server = await startServer()
    server.on('upgrade', route.upgrade)
    await closeServer(upstream)
    await expectRejection('/ws', 503)
    sinon.assert.calledOnce(wsError)
    assert.strictEqual(wsError.firstCall.args[0].code, 'ECONNREFUSED')
  })

  it('proxies ordinary HTTP and WebSocket traffic on the same HTTP target', async () => {
    const route = proxy('/both', { target: target.replace('ws:', 'http:'), ws: true })
    server = await startServer(route)
    server.on('upgrade', route.upgrade)
    assert.strictEqual((await request(server, '/both')).body, 'http')
    assert.strictEqual((await greeting(connect('/both'))).url, '/both')
  })

  it('preserves upstream handshake rejections and times out stalled handshakes', async () => {
    backend.close()
    upstream.on('upgrade', (req, socket) => {
      if (req.url === '/denied') {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      } else {
        socket.on('end', () => socket.destroy())
        socket.resume()
      }
    })
    const wsError = sinon.spy()
    const lifecycle = sinon.spy()
    const route = proxy('/', {
      target,
      ws: true,
      proxyTimeout: 100,
      events: { wsError, wsOpen: lifecycle, wsClose: lifecycle }
    })
    server = await startServer()
    server.on('upgrade', route.upgrade)
    await expectRejection('/denied', 401)
    await expectRejection('/slow', 504)
    sinon.assert.notCalled(lifecycle)
    sinon.assert.calledOnce(wsError)
    assert.strictEqual(wsError.firstCall.args[0].code, 'ETIMEDOUT')
  })

  it('handles throwing handshake callbacks without a second error', async () => {
    const wsError = sinon.spy()
    const route = proxy('/', {
      target,
      ws: true,
      events: {
        proxyReqWs () { throw new Error('failed to prepare handshake') },
        wsError
      }
    })
    server = await startServer()
    server.on('upgrade', route.upgrade)
    await expectRejection('/test', 500)
    sinon.assert.calledOnce(wsError)
    assert.strictEqual(wsError.firstCall.args[0].message, 'failed to prepare handshake')
  })

  it('closes the socket when the error handler itself throws', async () => {
    const wsError = sinon.stub().throws(new Error('error handler failed'))
    const route = proxy('/', {
      ws: true,
      target,
      rewrite () { throw new Error('rewrite failed') },
      events: { wsError }
    })
    const socket = new PassThrough()
    const req = new http.IncomingMessage(socket)
    req.url = '/'
    req.method = 'GET'
    req.headers.upgrade = 'websocket'
    await route.upgrade(req, socket, Buffer.alloc(0))
    sinon.assert.calledOnce(wsError)
    assert.strictEqual(wsError.firstCall.args[0].message, 'rewrite failed')
    assert.strictEqual(socket.destroyed, true)
  })

  it('rejects unrelated protocols and invalid dispatcher entries', async () => {
    assert.throws(() => proxy.upgrade(new Koa(), () => {}), TypeError)
    const route = proxy('/', { target, ws: true })
    const socket = new PassThrough()
    const req = { method: 'GET', headers: { upgrade: 'h2c' } }
    await route.upgrade(req, socket, Buffer.alloc(0))
    assert.ok(socket.read().toString().startsWith('HTTP/1.1 400'))
  })

  it('does not start an upgrade after a disconnect during lookup', async () => {
    const ws = sinon.stub(proxy.proxy, 'ws')
    const route = proxy('/', async () => ({ ws: true, target }))
    const socket = new PassThrough()
    const req = new http.IncomingMessage(socket)
    req.url = '/'
    req.method = 'GET'
    req.headers.upgrade = 'websocket'
    const pending = route.upgrade(req, socket, Buffer.alloc(0))
    socket.destroy()
    await pending
    sinon.assert.notCalled(ws)
  })

  it('passes the original upgrade head and wss target through unchanged', async () => {
    const ws = sinon.stub(proxy.proxy, 'ws')
    const head = Buffer.from([129, 0])
    const req = new http.IncomingMessage(new PassThrough())
    req.method = 'GET'
    req.url = '/feed'
    req.headers.upgrade = 'websocket'
    const route = proxy('/feed', { ws: true, target: 'wss://example.test' })
    const socket = new PassThrough()
    await route.upgrade(req, socket, head)
    sinon.assert.calledOnce(ws)
    assert.strictEqual(ws.firstCall.args[2], head)
    assert.strictEqual(ws.firstCall.args[3].target, 'wss://example.test')
    socket.destroy()
  })
})
