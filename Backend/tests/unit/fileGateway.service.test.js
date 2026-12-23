const { test, describe, mock } = require('node:test')
const assert = require('node:assert')

describe('fileGateway.service', () => {
  test('uploadFile: sukses, kirim category sebelum file, balas {id}', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'

    let formDataDikirim
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      formDataDikirim = opts.body
      assert.strictEqual(url, 'https://gw.test/v1/files')
      assert.strictEqual(opts.headers['X-Api-Key'], 'sk_test')
      return new Response(JSON.stringify({ id: 'f_abc', path: 'x', name: 'x', size: 1, mimeType: 'image/jpeg', category: 'attendance', public: false, createdAt: '2026-01-01' }), { status: 201 })
    })

    const { uploadFile } = require('../../src/services/fileGateway.service')
    const hasil = await uploadFile(Buffer.from('x'), 'foto.jpg', 'image/jpeg', 'attendance')

    assert.strictEqual(hasil.id, 'f_abc')
    assert.ok(formDataDikirim instanceof FormData)
  })

  test('uploadFile: non-2xx dan network error → FileGatewayError', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    const { uploadFile, FileGatewayError } = require('../../src/services/fileGateway.service')

    t.mock.method(globalThis, 'fetch', async () => new Response('boom', { status: 500 }))
    await assert.rejects(() => uploadFile(Buffer.from('x'), 'foto.jpg', 'image/jpeg', 'attendance'), FileGatewayError)

    t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed') })
    await assert.rejects(() => uploadFile(Buffer.from('x'), 'foto.jpg', 'image/jpeg', 'attendance'), FileGatewayError)
  })

  test('uploadFile: 2xx dengan body bukan JSON → FileGatewayError, bukan SyntaxError', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    const { uploadFile, FileGatewayError } = require('../../src/services/fileGateway.service')

    t.mock.method(globalThis, 'fetch', async () => new Response('<html>bad gateway</html>', { status: 200 }))
    await assert.rejects(
      () => uploadFile(Buffer.from('x'), 'foto.jpg', 'image/jpeg', 'attendance'),
      (err) => err instanceof FileGatewayError
    )
  })

  test('resolveLinks: ids kosong → Map kosong tanpa memanggil fetch', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    let fetchDipanggil = false
    t.mock.method(globalThis, 'fetch', async () => { fetchDipanggil = true; return new Response('{}') })

    const { resolveLinks } = require('../../src/services/fileGateway.service')
    const hasil = await resolveLinks([])

    assert.strictEqual(fetchDipanggil, false)
    assert.ok(hasil instanceof Map)
    assert.strictEqual(hasil.size, 0)
  })

  test('resolveLinks: sukses → url untuk yang ada, null untuk missing', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    let urlDipanggil, methodDipanggil, headerDipanggil, bodyDipanggil
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      urlDipanggil = url
      methodDipanggil = opts.method
      headerDipanggil = opts.headers
      bodyDipanggil = JSON.parse(opts.body)
      return new Response(JSON.stringify({
        links: [{ id: 'f_1', url: 'https://obs.test/f_1?sig=a', expiresAt: '2026-12-23T12:00:00Z' }],
        missing: ['f_2'],
      }), { status: 200 })
    })

    const { resolveLinks } = require('../../src/services/fileGateway.service')
    const hasil = await resolveLinks(['f_1', 'f_2'])

    assert.strictEqual(urlDipanggil, 'https://gw.test/v1/files/links')
    assert.strictEqual(methodDipanggil, 'POST')
    assert.strictEqual(headerDipanggil['X-Api-Key'], 'sk_test')
    assert.deepStrictEqual(bodyDipanggil, { ids: ['f_1', 'f_2'] })
    assert.strictEqual(hasil.get('f_1'), 'https://obs.test/f_1?sig=a')
    assert.strictEqual(hasil.get('f_2'), null)
  })

  test('resolveLinks: gateway gagal (throw / non-2xx) → semua id null, tidak throw', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    const { resolveLinks } = require('../../src/services/fileGateway.service')
    t.mock.method(console, 'warn', () => {})

    t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed') })
    const hasilThrow = await resolveLinks(['f_1', 'f_2'])
    assert.deepStrictEqual([...hasilThrow.entries()], [['f_1', null], ['f_2', null]])

    t.mock.method(globalThis, 'fetch', async () => new Response('boom', { status: 503 }))
    const hasilStatus = await resolveLinks(['f_1', 'f_2'])
    assert.deepStrictEqual([...hasilStatus.entries()], [['f_1', null], ['f_2', null]])
  })

  test('deleteFile: sukses tidak throw dan memanggil DELETE /v1/files/{id}', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    let urlDipanggil, methodDipanggil
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      urlDipanggil = url
      methodDipanggil = opts.method
      return new Response(null, { status: 204 })
    })

    const { deleteFile } = require('../../src/services/fileGateway.service')
    await assert.doesNotReject(() => deleteFile('f_x'))
    assert.strictEqual(urlDipanggil, 'https://gw.test/v1/files/f_x')
    assert.strictEqual(methodDipanggil, 'DELETE')
  })

  test('deleteFile: gagal (throw / non-2xx) tetap tidak throw, cuma warn', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    const { deleteFile } = require('../../src/services/fileGateway.service')
    const warn = t.mock.method(console, 'warn', () => {})

    t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed') })
    await assert.doesNotReject(() => deleteFile('f_x'))

    t.mock.method(globalThis, 'fetch', async () => new Response('nope', { status: 404 }))
    await assert.doesNotReject(() => deleteFile('f_x'))

    assert.strictEqual(warn.mock.callCount(), 2)
  })
})
