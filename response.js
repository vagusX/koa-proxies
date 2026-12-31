const zlib = require('zlib')
const { Writable, pipeline } = require('stream')
const { promisify } = require('util')
const passes = Object.values(require('http-proxy/lib/http-proxy/passes/web-outgoing'))

const pump = promisify(pipeline)
const decoders = new Map([
  ['gzip', zlib.createGunzip],
  ['br', zlib.createBrotliDecompress],
  ['deflate', zlib.createInflate]
])

function noTransform (headers) {
  return /(?:^|,)\s*no-transform\s*(?:,|$)/i.test(headers['cache-control'])
}

function sendHeaders (req, res, upstream, options) {
  for (const pass of passes) pass(req, res, upstream, options)
}

module.exports = async function transform (upstream, ctx, options, callback, limit) {
  const { req, res } = ctx
  const headers = upstream.headers
  const encoding = (headers['content-encoding'] || 'identity').toLowerCase()
  const decode = decoders.get(encoding)
  if (noTransform(req.headers) || noTransform(headers) || headers['content-range'] ||
    req.method === 'HEAD' || [204, 205, 206, 304].includes(upstream.statusCode) ||
    /^text\/event-stream\b/i.test(headers['content-type']) ||
    /^attachment\b/i.test(headers['content-disposition']) ||
    (encoding !== 'identity' && !decode) || Number(headers['content-length']) > limit) {
    sendHeaders(req, res, upstream, options)
    upstream.pipe(res)
    return
  }

  const chunks = []
  let total = 0
  const sink = new Writable({
    write (chunk, encoding, done) {
      total += chunk.length
      if (total > limit) return done(new RangeError('Decoded response exceeds maxResponseBytes'))
      chunks.push(chunk)
      done()
    }
  })
  const cancel = () => upstream.destroy()
  res.once('close', cancel)
  try {
    if (decode) await pump(upstream, decode(), sink)
    else await pump(upstream, sink)
  } finally {
    res.removeListener('close', cancel)
  }
  if (res.destroyed) return
  const result = await callback(Buffer.concat(chunks, total), upstream, ctx)
  if (res.destroyed) return
  if (typeof result !== 'string' && !Buffer.isBuffer(result)) {
    throw new TypeError('transformResponse must return a string or Buffer')
  }
  for (const key of ['content-encoding', 'transfer-encoding', 'etag', 'content-md5', 'digest', 'content-digest', 'repr-digest', 'last-modified', 'accept-ranges', 'trailer']) {
    delete headers[key]
  }
  headers['content-length'] = String(Buffer.byteLength(result))
  sendHeaders(req, res, upstream, options)
  res.end(result)
}
