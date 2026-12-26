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
