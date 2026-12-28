const { test, describe } = require('node:test')
const assert = require('node:assert')
const {
  buildBusinessPartnerPayload,
  buildIdempotencyKey,
  __jalankanSinkronKeSap: jalankanSinkronKeSap,
} = require('../../src/controllers/noo.controller')
const Customer = require('../../src/models/customer.model')
const NooSyncLog = require('../../src/models/nooSyncLog.model')
const { generateCandidateCardCode } = require('../../src/utils/sapCardCode.util')

describe('buildIdempotencyKey', () => {
  test('format persis noo-{id}-attempt-{n}', () => {
    assert.strictEqual(buildIdempotencyKey(42, 1), 'noo-42-attempt-1')
  })
})

describe('buildBusinessPartnerPayload', () => {
  test('groupCode dari channel.sap_group_code, UDF dari channel/customerGroup/area/submitter', () => {
    const payload = buildBusinessPartnerPayload(
      { card_code: 'ABCJKT001', name: 'TOKO A', address: 'JL A', phone: '0812' },
      {
        channel: { code: 'GT', sap_group_code: 102 },
        area: { code: 'JKT' },
        customerGroup: { code: 'REG' },
        submitter: { sap_slpcode: 'S001' },
      }
    )
    assert.strictEqual(payload.cardCode, 'ABCJKT001')
    assert.strictEqual(payload.groupCode, 102)
    assert.strictEqual(payload.udf.U_IDU_CC_CHANNEL, 'GT')
    assert.strictEqual(payload.udf.U_IDU_CC_GRPCUST, 'REG')
    assert.strictEqual(payload.udf.U_IDU_CC_SALESMAN, 'S001')
    assert.strictEqual(payload.udf.U_IDU_AREA, 'JKT')
    assert.strictEqual(payload.shipTo[0].street, 'JL A')
  })
})

// Important 2 review: jalankanSinkronKeSap TIDAK PERNAH DB/HTTP sungguhan
// di sini -- globalThis.fetch dimock (sama pola tests/unit/sapGateway.
// service.test.js), Customer.update/NooSyncLog.create dimock langsung di
// model-nya (keduanya method statis Sequelize, aman dimock/direstore per
// tes lewat t.mock.method, dibuktikan tidak bocor antar tes).
describe('jalankanSinkronKeSap (private, diekspor test-only lewat __jalankanSinkronKeSap)', () => {

  const customer = () => ({
    id: 1,
    name: 'TOKO A',
    address: 'JL A',
    phone: '0812',
    card_code: 'ABCJKT001',
  })

  const refs = () => ({
    channel: { code: 'GT', sap_group_code: 102 },
    area: { code: 'JKT' },
    customerGroup: { code: 'REG' },
    submitter: { sap_slpcode: 'S001' },
  })

  const aktor = { id: 99 }

  const responGet404 = () =>
    new Response(JSON.stringify({ code: 'NOT_FOUND', message: 'tidak ada' }), { status: 404 })

  const responPost422Collision = () =>
    new Response(
      JSON.stringify({ code: 'SAP_BUSINESS_ERROR', message: 'gagal', sap: { code: '-5002', message: 'CardCode sudah ada' } }),
      { status: 422 }
    )

  test('422 collision -> bump ke kandidat tersedia -> SYNCED pada attempt kedua', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    let postCount = 0
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') return responGet404()
      postCount += 1
      if (postCount === 1) return responPost422Collision()
      return new Response(JSON.stringify({ name: 'TOKO A', groupCode: 102 }), { status: 201 })
    })
    t.mock.method(Customer, 'update', async () => [1])
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    const kandidatHarapan = generateCandidateCardCode({ storeName: 'TOKO A', areaCode: 'JKT', attempt: 1 })

    const hasil = await jalankanSinkronKeSap(customer(), refs(), 1, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNCED')
    assert.strictEqual(hasil.attempt, 2)
    assert.strictEqual(hasil.cardCode, kandidatHarapan)
    assert.strictEqual(postCount, 2, 'harus ada 2 panggilan POST: attempt gagal (collision) + attempt bump yang sukses')
  })

  test('collision bump kena UNIQUE index lokal -> lanjut ke kandidat berikutnya, BUKAN melempar/500 (Critical 1)', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    let postCount = 0
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') return responGet404()
      postCount += 1
      if (postCount === 1) return responPost422Collision()
      return new Response(JSON.stringify({ name: 'TOKO A', groupCode: 102 }), { status: 201 })
    })

    let updateCount = 0
    t.mock.method(Customer, 'update', async () => {
      updateCount += 1
      if (updateCount === 1) {
        const err = new Error('Duplicate entry for key uniq_customers_card_code')
        err.name = 'SequelizeUniqueConstraintError'
        throw err
      }
      return [1]
    })
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    // Kandidat index 1 (attempt urutan ke-2) DIANGGAP tertabrak index unik
    // lokal (updateCount === 1 di atas) -- harus SKIP ke index 2, bukan
    // melempar SequelizeUniqueConstraintError ke luar jalankanSinkronKeSap.
    const kandidatYangDiskip = generateCandidateCardCode({ storeName: 'TOKO A', areaCode: 'JKT', attempt: 1 })
    const kandidatHarapan = generateCandidateCardCode({ storeName: 'TOKO A', areaCode: 'JKT', attempt: 2 })
    assert.notStrictEqual(kandidatYangDiskip, kandidatHarapan, 'precondition tes: dua kandidat ini harus berbeda')

    const hasil = await jalankanSinkronKeSap(customer(), refs(), 1, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNCED', 'tertabrak unique index lokal TIDAK BOLEH membuat jalankanSinkronKeSap melempar/gagal')
    assert.strictEqual(hasil.cardCode, kandidatHarapan, 'harus memakai kandidat index 2 (yang index 1 di-skip)')
    assert.strictEqual(updateCount, 2, 'harus ada 2 percobaan tulis Customer.update: 1 tertabrak unique, 1 berhasil')
  })

  test('attempt habis (collision terus-menerus sampai MAX_CODE_ATTEMPTS) -> SYNC_FAILED, bukan loop tanpa batas', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    let postCount = 0
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') return responGet404()
      postCount += 1
      return responPost422Collision()
    })
    t.mock.method(Customer, 'update', async () => [1])
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    const hasil = await jalankanSinkronKeSap(customer(), refs(), 1, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNC_FAILED')
    assert.strictEqual(hasil.attempt, 3, 'MAX_CODE_ATTEMPTS di modul ini = 3 -- harus berhenti tepat di situ, bukan lebih')
    assert.strictEqual(postCount, 3, 'harus tepat 3 panggilan POST ke gateway, bukan tanpa batas')
  })

  test('dryRun:true -> DRY_RUN, TIDAK PERNAH SYNCED', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    t.mock.method(globalThis, 'fetch', async () =>
      new Response(JSON.stringify({ dryRun: true, payload: { cardCode: 'ABCJKT001' } }), { status: 200 }))
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    const hasil = await jalankanSinkronKeSap(customer(), refs(), 1, aktor)

    assert.strictEqual(hasil.finalStatus, 'DRY_RUN')
    assert.strictEqual(hasil.attempt, 1)
  })

  test('422 collision tapi BP yang sudah ada ternyata MILIK SENDIRI (slpcode + nama cocok) -> SYNCED tanpa bump (Important 1 / Anti-Goal: no duplicate BP)', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    let postCount = 0
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') {
        return new Response(JSON.stringify({ name: 'TOKO A', udf: { U_IDU_CC_SALESMAN: 'S001' } }), { status: 200 })
      }
      postCount += 1
      return responPost422Collision()
    })
    let updateCalled = false
    t.mock.method(Customer, 'update', async () => { updateCalled = true; return [1] })
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    const hasil = await jalankanSinkronKeSap(customer(), refs(), 1, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNCED')
    assert.strictEqual(hasil.attempt, 1, 'tidak boleh bump attempt -- ini bukan collision genuine')
    assert.strictEqual(hasil.cardCode, 'ABCJKT001', 'cardCode TIDAK BOLEH berubah -- BP yang sudah ada ini milik NOO ini sendiri')
    assert.strictEqual(postCount, 1, 'TIDAK BOLEH ada POST kedua -- itu akan membuat BusinessPartner dobel di SAP')
    assert.strictEqual(updateCalled, false, 'tidak boleh ada bump card_code sama sekali')
  })

})
