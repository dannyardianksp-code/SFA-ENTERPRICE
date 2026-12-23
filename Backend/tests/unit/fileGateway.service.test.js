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

  test('uploadFile: 2xx dengan body null → FileGatewayError (bukan TypeError)', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    const { uploadFile, FileGatewayError } = require('../../src/services/fileGateway.service')

    t.mock.method(globalThis, 'fetch', async () => new Response('null', { status: 201 }))
    await assert.rejects(
      () => uploadFile(Buffer.from('x'), 'foto.jpg', 'image/jpeg', 'attendance'),
      (err) => err instanceof FileGatewayError && /tanpa id/.test(err.message)
    )
  })

  test('uploadFile: 2xx dengan body {} / id bukan string / id kosong → FileGatewayError, bukan {id: undefined}', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    const { uploadFile, FileGatewayError } = require('../../src/services/fileGateway.service')

    for (const body of ['{}', '{"id":123}', '{"id":""}']) {
      t.mock.method(globalThis, 'fetch', async () => new Response(body, { status: 201 }))
      await assert.rejects(
        () => uploadFile(Buffer.from('x'), 'foto.jpg', 'image/jpeg', 'attendance'),
        (err) => err instanceof FileGatewayError,
        `body ${body} harus jadi FileGatewayError`
      )
    }
  })

  test('uploadFile: body 2xx tanpa id → storePhoto fallback ke disk', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    t.mock.method(console, 'warn', () => {})
    t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 201 }))

    const { storePhoto } = require('../../src/utils/photoUpload.util')
    const hasil = await storePhoto(Buffer.from('isi'), 'uji-tanpa-id.jpg', 'image/jpeg', 'attendance')

    assert.match(hasil, /^\/uploads\/\d+-uji-tanpa-id\.jpg$/)
    const lokasi = require('path').join(__dirname, '..', '..', 'uploads', hasil.replace('/uploads/', ''))
    require('fs').unlinkSync(lokasi)
  })

  test('semua panggilan fetch membawa AbortSignal (timeout)', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    const sinyal = []
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      sinyal.push(opts.signal)
      if (opts.method === 'DELETE') return new Response(null, { status: 204 })
      if (url.endsWith('/links')) return new Response(JSON.stringify({ links: [], missing: [] }), { status: 200 })
      return new Response(JSON.stringify({ id: 'f_1' }), { status: 201 })
    })

    const svc = require('../../src/services/fileGateway.service')
    await svc.uploadFile(Buffer.from('x'), 'foto.jpg', 'image/jpeg', 'attendance')
    await svc.resolveLinks(['f_1'])
    await svc.deleteFile('f_1')

    assert.strictEqual(sinyal.length, 3)
    for (const s of sinyal) assert.ok(s instanceof AbortSignal)
    assert.ok(svc.TIMEOUT_UPLOAD_MS < 15000, 'upload harus timeout jauh di bawah timeout client mobile 15s')
  })

  test('timeout (TimeoutError dari AbortSignal) → upload FileGatewayError, links null, delete tidak throw', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    t.mock.method(console, 'warn', () => {})
    // Fetch yang "macet": baru reject saat signal-nya abort. Signal di sini
    // di-abort manual (bukan nunggu 8 detik) dengan alasan TimeoutError,
    // persis seperti yang dilempar AbortSignal.timeout().
    t.mock.method(globalThis, 'fetch', (url, opts) => new Promise((_, reject) => {
      opts.signal.addEventListener('abort', () => reject(opts.signal.reason))
    }))
    t.mock.method(AbortSignal, 'timeout', () => {
      const c = new AbortController()
      setImmediate(() => c.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')))
      return c.signal
    })

    const svc = require('../../src/services/fileGateway.service')
    await assert.rejects(
      () => svc.uploadFile(Buffer.from('x'), 'foto.jpg', 'image/jpeg', 'attendance'),
      (err) => err instanceof svc.FileGatewayError
    )
    const hasil = await svc.resolveLinks(['f_1'])
    assert.strictEqual(hasil.get('f_1'), null)
    await assert.doesNotReject(() => svc.deleteFile('f_1'))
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

  test('resolveLinks: > 100 id dipecah per 100 (batas gateway), hasil digabung jadi satu Map', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    const ukuranBatch = []
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      const { ids } = JSON.parse(opts.body)
      ukuranBatch.push(ids.length)
      // Meniru gateway sungguhan: tolak request di atas 100 id.
      if (ids.length > 100) return new Response('too many ids', { status: 400 })
      return new Response(JSON.stringify({
        links: ids.map((id) => ({ id, url: `https://obs.test/${id}`, expiresAt: '2026-12-23T12:00:00Z' })),
        missing: [],
      }), { status: 200 })
    })

    const { resolveLinks } = require('../../src/services/fileGateway.service')
    const ids = Array.from({ length: 250 }, (_, i) => `f_${i}`)
    const hasil = await resolveLinks(ids)

    assert.deepStrictEqual([...ukuranBatch].sort((a, b) => b - a), [100, 100, 50])
    assert.ok(hasil instanceof Map)
    assert.deepStrictEqual([...hasil.keys()], ids)
    for (const id of ids) assert.strictEqual(hasil.get(id), `https://obs.test/${id}`)
  })

  test('resolveLinks: satu batch gagal cuma batch itu yang null, batch lain tetap ter-resolve', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    t.mock.method(console, 'warn', () => {})
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      const { ids } = JSON.parse(opts.body)
      if (ids.includes('f_150')) return new Response('boom', { status: 503 })
      return new Response(JSON.stringify({
        links: ids.map((id) => ({ id, url: `https://obs.test/${id}`, expiresAt: '2026-12-23T12:00:00Z' })),
        missing: [],
      }), { status: 200 })
    })

    const { resolveLinks } = require('../../src/services/fileGateway.service')
    const ids = Array.from({ length: 250 }, (_, i) => `f_${i}`)
    const hasil = await resolveLinks(ids)

    assert.strictEqual(hasil.size, 250)
    assert.strictEqual(hasil.get('f_0'), 'https://obs.test/f_0')
    assert.strictEqual(hasil.get('f_99'), 'https://obs.test/f_99')
    assert.strictEqual(hasil.get('f_100'), null)
    assert.strictEqual(hasil.get('f_199'), null)
    assert.strictEqual(hasil.get('f_200'), 'https://obs.test/f_200')
    assert.strictEqual(hasil.get('f_249'), 'https://obs.test/f_249')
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
