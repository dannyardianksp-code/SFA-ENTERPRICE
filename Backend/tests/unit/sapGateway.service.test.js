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

  test('getBusinessPartner: sukses, GET ke URL yang benar, TANPA Idempotency-Key -> {ok:true, data}', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    let headerDikirim
    let methodDikirim
    let urlDikirim
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      urlDikirim = url
      methodDikirim = opts.method
      headerDikirim = opts.headers
      return new Response(JSON.stringify({ cardCode: 'ABCJKT001', name: 'TOKO A', groupCode: 102, udf: { U_IDU_CC_SALESMAN: 'S001' } }), { status: 200 })
    })
    const { getBusinessPartner } = require('../../src/services/sapGateway.service')
    const hasil = await getBusinessPartner('ABCJKT001')
    assert.strictEqual(urlDikirim, 'https://gw.test/v1/sap/business-partners/ABCJKT001')
    assert.strictEqual(methodDikirim, 'GET')
    assert.strictEqual(headerDikirim['X-Api-Key'], 'sgw_test')
    assert.strictEqual(headerDikirim['Idempotency-Key'], undefined, 'GET murni baca, tidak boleh kirim Idempotency-Key')
    assert.strictEqual(hasil.ok, true)
    assert.strictEqual(hasil.data.cardCode, 'ABCJKT001')
    assert.strictEqual(hasil.data.udf.U_IDU_CC_SALESMAN, 'S001')
  })

  test('getBusinessPartner: 404 NOT_FOUND -> {ok:false, status:404}, TIDAK throw', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    t.mock.method(globalThis, 'fetch', async () =>
      new Response(JSON.stringify({ code: 'NOT_FOUND', message: 'CardCode tidak ditemukan', requestId: 'r2' }), { status: 404 }))
    const { getBusinessPartner } = require('../../src/services/sapGateway.service')
    const hasil = await getBusinessPartner('TIDAKADA001')
    assert.strictEqual(hasil.ok, false)
    assert.strictEqual(hasil.status, 404)
    assert.strictEqual(hasil.error.code, 'NOT_FOUND')
    assert.strictEqual(hasil.requestId, 'r2')
  })

  test('getBusinessPartner: network error/timeout -> throw SapGatewayError', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    const { getBusinessPartner, SapGatewayError } = require('../../src/services/sapGateway.service')
    t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed') })
    await assert.rejects(
      () => getBusinessPartner('ABCJKT001'),
      SapGatewayError
    )
  })

  // Ground truth dari gateway SAP sungguhan (2026-12-29): POST create
  // MENOLAK TOTAL key shipTo/billTo ("tidak diizinkan") -- satu-satunya
  // jalur gateway menerima alamat (street) adalah PATCH dengan body
  // `addresses: [{type, name, street}]`, type cuma boleh 'shipTo'/'billTo'.
  test('updateBusinessPartnerAddresses: PATCH ke URL benar, body addresses shipTo+billTo, kirim header wajib', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    let urlDikirim, methodDikirim, headerDikirim, bodyDikirim
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      urlDikirim = url
      methodDikirim = opts.method
      headerDikirim = opts.headers
      bodyDikirim = JSON.parse(opts.body)
      return new Response(JSON.stringify({ cardCode: 'ABCJKT001', shipTo: [{ street: 'JL A' }] }), { status: 200 })
    })
    const { updateBusinessPartnerAddresses } = require('../../src/services/sapGateway.service')
    const hasil = await updateBusinessPartnerAddresses('ABCJKT001', 'JL A', { clientUser: 'budi', clientRef: 'NOO-1' })
    assert.strictEqual(urlDikirim, 'https://gw.test/v1/sap/business-partners/ABCJKT001')
    assert.strictEqual(methodDikirim, 'PATCH')
    assert.strictEqual(headerDikirim['X-Api-Key'], 'sgw_test')
    assert.strictEqual(headerDikirim['X-Client-User'], 'budi')
    assert.strictEqual(headerDikirim['X-Client-Ref'], 'NOO-1')
    assert.deepStrictEqual(bodyDikirim, {
      addresses: [
        { type: 'shipTo', name: 'ABCJKT001', street: 'JL A' },
        { type: 'billTo', name: 'ABCJKT001', street: 'JL A' },
      ],
    })
    assert.strictEqual(hasil.ok, true)
  })

  test('updateBusinessPartnerAddresses: error bisnis (mis. 422 already exists) -> ok:false, error terisi, TIDAK throw', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    t.mock.method(globalThis, 'fetch', async () =>
      new Response(JSON.stringify({ code: 'SAP_BUSINESS_ERROR', message: 'This entry already exists in the following tables (ODBC -2035)', requestId: 'r3', sap: { code: -2035 } }), { status: 422 }))
    const { updateBusinessPartnerAddresses } = require('../../src/services/sapGateway.service')
    const hasil = await updateBusinessPartnerAddresses('ABCJKT001', 'JL A')
    assert.strictEqual(hasil.ok, false)
    assert.strictEqual(hasil.status, 422)
    assert.strictEqual(hasil.error.code, 'SAP_BUSINESS_ERROR')
    assert.strictEqual(hasil.requestId, 'r3')
  })

  test('updateBusinessPartnerAddresses: network error/timeout -> throw SapGatewayError', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    const { updateBusinessPartnerAddresses, SapGatewayError } = require('../../src/services/sapGateway.service')
    t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed') })
    await assert.rejects(
      () => updateBusinessPartnerAddresses('ABCJKT001', 'JL A'),
      SapGatewayError
    )
  })

  test('updateBusinessPartnerAddresses: 2xx dengan body bukan JSON -> SapGatewayError', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    const { updateBusinessPartnerAddresses, SapGatewayError } = require('../../src/services/sapGateway.service')
    t.mock.method(globalThis, 'fetch', async () => new Response('<html>bad gateway</html>', { status: 200 }))
    await assert.rejects(
      () => updateBusinessPartnerAddresses('ABCJKT001', 'JL A'),
      (err) => err instanceof SapGatewayError
    )
  })
})
