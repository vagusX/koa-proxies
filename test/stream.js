const assert = require('assert')
const http = require('http')
const { once } = require('events')
const proxy = require('..')
const { startServer, closeServer } = require('./util')

describe('streaming responses', () => {
  let server, upstream, client, source

  afterEach(async () => {
    if (client) client.destroy()
    if (source) source.destroy()
    await Promise.all([closeServer(server), closeServer(upstream)])
  })

  function get () {
    client = http.get({ host: '127.0.0.1', port: server.address().port, agent: false })
    return once(client, 'response').then(([res]) => res)
  }

  it('delivers an SSE heartbeat and a UTF-8 event before upstream finishes', async () => {
    upstream = await startServer(ctx => {
      ctx.respond = false
      source = ctx.res
      source.setHeader('content-type', 'text/event-stream')
      source.write(': ping\n\n')
    })
    server = await startServer(proxy('/', 'http://127.0.0.1:' + upstream.address().port))
    const res = await get()
    res.setEncoding('utf8')
    assert.strictEqual(res.headers['content-type'], 'text/event-stream')
    let body = ''
    const until = suffix => new Promise(resolve => {
      function collect (chunk) {
        body += chunk
        if (body.endsWith(suffix)) {
          res.removeListener('data', collect)
          resolve()
        }
      }
      res.on('data', collect)
    })
    await until(': ping\n\n')
    const bytes = Buffer.from('data: 你好\n\n')
    // Wait for the receiver before sending the rest of the first character.
    // Two synchronous writes could otherwise be coalesced into a single read.
    const prefix = until('data: ')
    source.write(bytes.slice(0, 7))
    await prefix
    const event = until('data: 你好\n\n')
    source.write(bytes.slice(7))
    await event
    assert.strictEqual(source.finished, false)
    const ended = once(res, 'end')
    source.end()
    await ended
    assert.strictEqual(body, ': ping\n\ndata: 你好\n\n')
  })

  it('pauses upstream on downstream write pressure and resumes on drain', async () => {
    upstream = await startServer(ctx => {
      ctx.respond = false
      source = ctx.res
      source.write('A')
    })
    let downstream, incoming, paused
    const pressure = new Promise(resolve => { paused = resolve })
    server = await startServer(async (ctx, next) => {
      downstream = ctx.res
      const write = downstream.write
      downstream.write = function (...args) {
        downstream.write = write
        write.apply(this, args)
        return false
      }
      await next()
    }, proxy('/', {
      target: 'http://127.0.0.1:' + upstream.address().port,
      events: {
        proxyRes (res) {
          incoming = res
          res.once('pause', paused)
        }
      }
    }))
    const res = await get()
    const chunks = []
    res.on('data', chunk => chunks.push(chunk))
    await pressure
    assert.ok(incoming.isPaused())
    const ended = once(res, 'end')
    // Older Node versions can restart pipe flow without updating isPaused().
    // Verify delivery of bytes sent after the pause instead.
    const resumed = once(incoming, 'data')
    source.end('B')
    downstream.emit('drain')
    const [chunk] = await resumed
    assert.strictEqual(chunk.toString(), 'B')
    await ended
    assert.strictEqual(Buffer.concat(chunks).toString(), 'AB')
  })
})
