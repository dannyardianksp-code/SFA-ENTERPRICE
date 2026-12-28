const { test, describe } = require('node:test')
const assert = require('node:assert')

describe('sapGateway.service', () => {
  test('createBusinessPartner: sukses, kirim header wajib, balas {ok:true, dryRun:false, data}', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    let headerDikirim
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      headerDikirim = opts.headers
      assert.strictEqual(url, 'https://gw.test/v1/sap/business-partners')
      assert.strictEqual(opts.method, 'POST')
      return new Response(JSON.stringify({ cardCode: 'ABCJKT001', name: 'TOKO A', groupCode: 102 }), { status: 201 })
    })
    const { createBusinessPartner } = require('../../src/services/sapGateway.service')
    const hasil = await createBusinessPartner(
      { cardCode: 'ABCJKT001', name: 'TOKO A', groupCode: 102 },
      { idempotencyKey: 'noo-1-attempt-1', clientUser: 'budi', clientRef: 'NOO-1' }
    )
    assert.strictEqual(headerDikirim['X-Api-Key'], 'sgw_test')
    assert.strictEqual(headerDikirim['Idempotency-Key'], 'noo-1-attempt-1')
    assert.strictEqual(headerDikirim['X-Client-User'], 'budi')
    assert.strictEqual(headerDikirim['X-Client-Ref'], 'NOO-1')
    assert.strictEqual(hasil.ok, true)
    assert.strictEqual(hasil.dryRun, false)
    assert.strictEqual(hasil.data.cardCode, 'ABCJKT001')
  })

  test('createBusinessPartner: dryRun:true pada body -> hasil.dryRun true, ok true', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    t.mock.method(globalThis, 'fetch', async () =>
      new Response(JSON.stringify({ dryRun: true, payload: { cardCode: 'ABCJKT001' } }), { status: 200 }))
    const { createBusinessPartner } = require('../../src/services/sapGateway.service')
    const hasil = await createBusinessPartner({ cardCode: 'ABCJKT001', name: 'x', groupCode: 102 }, { idempotencyKey: 'k' })
    assert.strictEqual(hasil.dryRun, true)
    assert.strictEqual(hasil.ok, true)
  })

  test('createBusinessPartner: error bisnis (400/409/422/429/502/503) -> ok:false, error terisi, TIDAK throw', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    t.mock.method(globalThis, 'fetch', async () =>
      new Response(JSON.stringify({ code: 'SAP_BUSINESS_ERROR', message: 'gagal', requestId: 'r1', sap: { code: '-5002', message: 'CardCode exists' } }), { status: 422 }))
    const { createBusinessPartner } = require('../../src/services/sapGateway.service')
    const hasil = await createBusinessPartner({ cardCode: 'x', name: 'x', groupCode: 102 }, { idempotencyKey: 'k' })
    assert.strictEqual(hasil.ok, false)
    assert.strictEqual(hasil.status, 422)
    assert.strictEqual(hasil.error.code, 'SAP_BUSINESS_ERROR')
    assert.strictEqual(hasil.error.sap.code, '-5002')
    assert.strictEqual(hasil.requestId, 'r1')
  })

  test('createBusinessPartner: 2xx dengan body bukan JSON -> SapGatewayError, bukan SyntaxError', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    const { createBusinessPartner, SapGatewayError } = require('../../src/services/sapGateway.service')
    t.mock.method(globalThis, 'fetch', async () => new Response('<html>bad gateway</html>', { status: 200 }))
    await assert.rejects(
      () => createBusinessPartner({ cardCode: 'x', name: 'x', groupCode: 102 }, { idempotencyKey: 'k' }),
      (err) => err instanceof SapGatewayError
    )
  })

  test('createBusinessPartner: non-2xx dengan body bukan JSON -> SapGatewayError, bukan SyntaxError', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    const { createBusinessPartner, SapGatewayError } = require('../../src/services/sapGateway.service')
    t.mock.method(globalThis, 'fetch', async () => new Response('<html>bad gateway</html>', { status: 503 }))
    await assert.rejects(
      () => createBusinessPartner({ cardCode: 'x', name: 'x', groupCode: 102 }, { idempotencyKey: 'k' }),
      (err) => err instanceof SapGatewayError
    )
  })

  test('createBusinessPartner: non-2xx dengan body JSON null -> {ok:false,...} tanpa throw', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    t.mock.method(globalThis, 'fetch', async () => new Response('null', { status: 502 }))
    const { createBusinessPartner } = require('../../src/services/sapGateway.service')
    const hasil = await createBusinessPartner({ cardCode: 'x', name: 'x', groupCode: 102 }, { idempotencyKey: 'k' })
    assert.strictEqual(hasil.ok, false)
    assert.strictEqual(hasil.status, 502)
    assert.strictEqual(hasil.data, null)
    assert.strictEqual(hasil.error.code, undefined)
    assert.strictEqual(hasil.requestId, null)
  })

  test('createBusinessPartner: network error/timeout -> throw SapGatewayError', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    const { createBusinessPartner, SapGatewayError } = require('../../src/services/sapGateway.service')
    t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed') })
    await assert.rejects(
      () => createBusinessPartner({ cardCode: 'x', name: 'x', groupCode: 102 }, { idempotencyKey: 'k' }),
      SapGatewayError
    )
  })
})
