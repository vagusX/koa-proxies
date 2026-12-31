const assert = require('assert')
const proxy = require('..')

describe('route parameter compatibility', () => {
  async function params (pattern, path) {
    let seen
    const middleware = proxy(pattern, value => {
      seen = value
      return false
    })
    await middleware({ path, req: {}, res: {} }, () => {})
    return seen
  }

  it('matches prefix boundaries, optional values, repeats and decoded segments', async () => {
    assert.deepStrictEqual(await params('/api/:id?', '/API/'), {})
    assert.strictEqual(await params('/api', '/apis'), undefined)
    assert.deepStrictEqual(await params('/api/:id', '/api/a%2Fb/extra'), { id: 'a/b' })
    assert.deepStrictEqual(await params('/api/:parts+', '/api/one/two'), { parts: ['one', 'two'] })
    assert.deepStrictEqual(await params('/api/:parts*', '/api'), {})
  })

  it('keeps numeric capture keys without mutating supplied patterns', async () => {
    const re = Object.freeze(/^\/old\/(\d+)$/)
    assert.deepStrictEqual(await params(['/new/:id', re], '/old/12'), { 0: '12' })
    assert.deepStrictEqual(await params(['/new/:id', re], '/new/42'), { id: '42' })
  })

  it('keeps flags and capture positions local to each array entry', async () => {
    const routes = [/^\/literal\(v1\)$/, /^\/Exact\/(\d+)$/, '/items/:id', /\/only/y]
    assert.strictEqual(await params(routes, '/exact/1'), undefined)
    assert.strictEqual(await params(routes, '/prefix/only'), undefined)
    assert.deepStrictEqual(await params(routes, '/Exact/2'), { 0: '2' })
    assert.deepStrictEqual(await params(routes, '/ITEMS/3'), { id: '3' })
    assert.deepStrictEqual(await params(/^\/item\/(?<id>\d+)$/, '/item/4'), { 0: '4' })
  })

  it('reports malformed parameters as exposed 400 errors', async () => {
    await assert.rejects(params('/api/:id', '/api/%'), {
      status: 400, expose: true, message: 'failed to decode param "%"'
    })
  })
})
