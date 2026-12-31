const { Readable } = require('stream')
const { URLSearchParams } = require('url')

// Rebuild only a body that earlier middleware has already consumed.
module.exports = async function requestBody (ctx, read, options) {
  const req = ctx.req
  const type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
  if (options.buffer) throw new TypeError('body and buffer cannot be used together')
  const value = type.startsWith('multipart/') ? undefined : await read(ctx)
  if (value === undefined) {
    // A completed stream cannot satisfy the original request framing.
    if (req.readableEnded && (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'])) {
      throw new TypeError('Request body already consumed. Provide a replacement or proxy before parsing')
    }
    return
  }

  let bytes
  if (Buffer.isBuffer(value)) bytes = value
  else if (typeof value === 'string') bytes = Buffer.from(value)
  else if (type === 'application/x-www-form-urlencoded') {
    const form = new URLSearchParams()
    for (const [name, field] of Object.entries(value)) {
      for (const item of [].concat(field)) form.append(name, item)
    }
    bytes = Buffer.from(form.toString())
  } else {
    bytes = Buffer.from(JSON.stringify(value))
    if (!type) options.headers = { 'content-type': 'application/json', ...options.headers }
  }

  options.headers = { ...options.headers }
  const incoming = { ...req.headers }
  for (const headers of [incoming, options.headers]) {
    for (const name of Object.keys(headers)) {
      if (/^(content-length|transfer-encoding|content-encoding)$/i.test(name)) delete headers[name]
    }
  }
  options.headers['content-length'] = String(bytes.length)
  options.buffer = Readable.from([bytes])
  return incoming
}
