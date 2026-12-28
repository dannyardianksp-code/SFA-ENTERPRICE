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

  test('422 collision tapi BP yang sudah ada ternyata MILIK SENDIRI (slpcode + nama + telepon cocok) -> SYNCED tanpa bump (Important 1 / Anti-Goal: no duplicate BP)', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    let postCount = 0
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') {
        return new Response(JSON.stringify({ name: 'TOKO A', phone: '0812', udf: { U_IDU_CC_SALESMAN: 'S001' } }), { status: 200 })
      }
      postCount += 1
      return responPost422Collision()
    })
    let updateCalled = false
    t.mock.method(Customer, 'update', async () => { updateCalled = true; return [1] })
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    // attemptAwal=2 -- ownership check HANYA jalan saat attempt > 1 (bukan di
    // percobaan pertama, karena di attempt 1 belum ada kemungkinan NOO ini
    // sendiri yang sudah pernah sampai SAP).
    const hasil = await jalankanSinkronKeSap(customer(), refs(), 2, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNCED')
    assert.strictEqual(hasil.attempt, 2, 'tidak boleh bump attempt -- ini bukan collision genuine')
    assert.strictEqual(hasil.cardCode, 'ABCJKT001', 'cardCode TIDAK BOLEH berubah -- BP yang sudah ada ini milik NOO ini sendiri')
    assert.strictEqual(postCount, 1, 'TIDAK BOLEH ada POST kedua -- itu akan membuat BusinessPartner dobel di SAP')
    assert.strictEqual(updateCalled, false, 'tidak boleh ada bump card_code sama sekali')
  })

  test('attempt === 1 -> ownership check TIDAK dijalankan sama sekali, collision langsung bump (attempt 1 mustahil sudah pernah sampai SAP)', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    let getCalled = false
    let postCount = 0
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') { getCalled = true; return responGet404() }
      postCount += 1
      if (postCount === 1) return responPost422Collision()
      return new Response(JSON.stringify({ name: 'TOKO A', groupCode: 102 }), { status: 201 })
    })
    t.mock.method(Customer, 'update', async () => [1])
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    const hasil = await jalankanSinkronKeSap(customer(), refs(), 1, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNCED')
    assert.strictEqual(hasil.attempt, 2, 'harus bump, bukan dianggap milik sendiri')
    assert.strictEqual(getCalled, false, 'GET verifikasi kepemilikan TIDAK boleh dipanggil sama sekali di attempt 1')
  })

  test('heuristik kepemilikan tiga-keadaan: slpcode+nama cocok TAPI telepon/alamat beda -> UNKNOWN (bukan FOREIGN), SYNC_FAILED, TIDAK bump (fix putaran 3)', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    let updateCalled = false
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') {
        return new Response(JSON.stringify({
          name: 'TOKO A',
          phone: '0899999999',
          shipTo: [{ street: 'JL LAIN SEKALI' }],
          udf: { U_IDU_CC_SALESMAN: 'S001' },
        }), { status: 200 })
      }
      return responPost422Collision()
    })
    t.mock.method(Customer, 'update', async () => { updateCalled = true; return [1] })
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    // Phone/address yang BISA dibandingkan tapi BEDA dulu ditafsirkan
    // sebagai bukti "FOREIGN" (aman bump) -- itu SALAH: phone/address
    // boleh berubah/berbeda format tanpa berarti outletnya beda, jadi ini
    // HARUS UNKNOWN (tidak terbukti milik sendiri, tidak terbukti juga
    // bukan) -> SYNC_FAILED, BUKAN bump.
    const hasil = await jalankanSinkronKeSap(customer(), refs(), 2, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNC_FAILED', 'telepon/alamat beda itu UNKNOWN, bukan FOREIGN -- tidak boleh bump')
    assert.strictEqual(updateCalled, false, 'tidak boleh ada bump card_code sama sekali saat UNKNOWN')
  })

  test('heuristik kepemilikan tiga-keadaan: tidak ada phone/address di kedua sisi (inconclusive) -> UNKNOWN, SYNC_FAILED, TIDAK bump (fix putaran 3)', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    let updateCalled = false
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') {
        // Tidak ada phone, tidak ada shipTo -- field identitas lain
        // (salesman+nama) cocok, tapi TIDAK ADA cara memverifikasi lebih
        // jauh. phone/address SAMA-SAMA opsional di NOO (validateCreate
        // Payload tidak mewajibkannya), jadi ini kasus yang TERJADI di
        // dunia nyata, bukan cuma teoretis.
        return new Response(JSON.stringify({ name: 'TOKO A', udf: { U_IDU_CC_SALESMAN: 'S001' } }), { status: 200 })
      }
      return responPost422Collision()
    })
    t.mock.method(Customer, 'update', async () => { updateCalled = true; return [1] })
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    const pelangganTanpaKontak = { ...customer(), phone: null, address: null }

    const hasil = await jalankanSinkronKeSap(pelangganTanpaKontak, refs(), 2, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNC_FAILED', 'tidak ada cara memastikan OWN atau FOREIGN -- harus berhenti, bukan ditebak')
    assert.strictEqual(updateCalled, false, 'tidak boleh ada bump card_code sama sekali saat UNKNOWN')
  })

  test('heuristik kepemilikan tiga-keadaan: respons BP tanpa field identitas sama sekali ({}) -> UNKNOWN, SYNC_FAILED (fix putaran 3)', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    let updateCalled = false
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') return new Response(JSON.stringify({}), { status: 200 })
      return responPost422Collision()
    })
    t.mock.method(Customer, 'update', async () => { updateCalled = true; return [1] })
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    const hasil = await jalankanSinkronKeSap(customer(), refs(), 2, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNC_FAILED')
    assert.strictEqual(updateCalled, false)
  })

  test('heuristik kepemilikan tiga-keadaan: salesman terbukti BEDA (comparable di kedua sisi) -> FOREIGN, aman bump', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    let postCount = 0
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') {
        return new Response(JSON.stringify({ name: 'TOKO A', phone: '0812', udf: { U_IDU_CC_SALESMAN: 'S999_BEDA' } }), { status: 200 })
      }
      postCount += 1
      if (postCount === 1) return responPost422Collision()
      return new Response(JSON.stringify({ name: 'TOKO A', groupCode: 102 }), { status: 201 })
    })
    t.mock.method(Customer, 'update', async () => [1])
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    const hasil = await jalankanSinkronKeSap(customer(), refs(), 2, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNCED', 'FOREIGN -> bump -> sukses di kandidat baru')
    assert.strictEqual(hasil.attempt, 3, 'harus bump dulu (FOREIGN terbukti), baru sukses')
    assert.strictEqual(hasil.cardCode !== 'ABCJKT001', true, 'cardCode harus berubah -- BP lama terbukti milik entitas lain')
  })

  test('heuristik kepemilikan tiga-keadaan: U_IDU_CC_SALESMAN string KOSONG di respons BP -> UNKNOWN (bukan FOREIGN), SYNC_FAILED, TIDAK bump (fix putaran 4)', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    let postCount = 0
    let updateCalled = false
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') {
        // Nama, telepon, dan alamat semuanya cocok -- satu-satunya yang
        // "beda" adalah UDF salesman yang kosong, dan kosong itu berarti
        // tidak ada data, BUKAN bukti salesman-nya beda.
        return new Response(JSON.stringify({
          name: 'TOKO A',
          phone: '0812',
          shipTo: [{ street: 'JL A' }],
          udf: { U_IDU_CC_SALESMAN: '' },
        }), { status: 200 })
      }
      postCount += 1
      return responPost422Collision()
    })
    t.mock.method(Customer, 'update', async () => { updateCalled = true; return [1] })
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    const hasil = await jalankanSinkronKeSap(customer(), refs(), 2, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNC_FAILED', 'salesman kosong itu UNKNOWN, bukan FOREIGN -- tidak boleh bump')
    assert.strictEqual(hasil.cardCode, 'ABCJKT001', 'cardCode TIDAK BOLEH berubah saat UNKNOWN')
    assert.strictEqual(postCount, 1, 'TIDAK BOLEH ada POST kedua -- itu bisa membuat BusinessPartner dobel di SAP')
    assert.strictEqual(updateCalled, false, 'tidak boleh ada bump card_code sama sekali saat UNKNOWN')
  })

  test('heuristik kepemilikan tiga-keadaan: U_IDU_CC_SALESMAN cuma beda spasi di ujung -> tetap OWN, SYNCED tanpa bump (fix putaran 4)', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    let updateCalled = false
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') {
        return new Response(JSON.stringify({ name: 'TOKO A', phone: '0812', udf: { U_IDU_CC_SALESMAN: 'S001 ' } }), { status: 200 })
      }
      return responPost422Collision()
    })
    t.mock.method(Customer, 'update', async () => { updateCalled = true; return [1] })
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    const hasil = await jalankanSinkronKeSap(customer(), refs(), 2, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNCED')
    assert.strictEqual(hasil.cardCode, 'ABCJKT001')
    assert.strictEqual(updateCalled, false, 'tidak boleh ada bump card_code sama sekali')
  })

  test('verifikasi GET ambigu (503) saat collision -> TIDAK dianggap aman untuk bump, SYNC_FAILED (Important 1)', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    let updateCalled = false
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') {
        return new Response(JSON.stringify({ code: 'SAP_UNAVAILABLE', message: 'gateway down' }), { status: 503 })
      }
      return responPost422Collision()
    })
    t.mock.method(Customer, 'update', async () => { updateCalled = true; return [1] })
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    const hasil = await jalankanSinkronKeSap(customer(), refs(), 2, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNC_FAILED', 'GET ambigu (bukan 404 pasti) TIDAK BOLEH ditafsirkan aman untuk bump')
    assert.strictEqual(updateCalled, false, 'tidak boleh bump card_code tanpa kepastian')
  })

  test('verifikasi GET gagal total (network error) saat collision -> SYNC_FAILED, bukan ditebak aman (Important 1)', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    let updateCalled = false
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') throw new Error('ECONNRESET')
      return responPost422Collision()
    })
    t.mock.method(Customer, 'update', async () => { updateCalled = true; return [1] })
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    const hasil = await jalankanSinkronKeSap(customer(), refs(), 2, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNC_FAILED')
    assert.strictEqual(updateCalled, false)
  })

  test('ownership check tetap jalan walau attempt sudah di MAX_CODE_ATTEMPTS -> tetap bisa SYNCED, bukan auto SYNC_FAILED (fix: ownership check tidak boleh unreachable)', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') {
        return new Response(JSON.stringify({ name: 'TOKO A', phone: '0812', udf: { U_IDU_CC_SALESMAN: 'S001' } }), { status: 200 })
      }
      return responPost422Collision()
    })
    let updateCalled = false
    t.mock.method(Customer, 'update', async () => { updateCalled = true; return [1] })
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    // attemptAwal = MAX_CODE_ATTEMPTS (3): budget bump sudah habis, TAPI ownership
    // check harus tetap dijalankan dan bisa resolve ke SYNCED.
    const hasil = await jalankanSinkronKeSap(customer(), refs(), 3, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNCED', 'ownership check harus tetap bisa SYNCED walau attempt budget sudah habis')
    assert.strictEqual(updateCalled, false)
  })

  test('card_code suffix seeding pakai suffix card_code AKTUAL, bukan attemptAwal -- 1 (Critical 1 round 2)', async (t) => {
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

    // customer.card_code sudah di suffix 002 (exports.create's retry loop sendiri
    // sudah maju duluan), TAPI noo_sync_attempts (attemptAwal) masih 1 -- dua
    // counter ini independen. Kandidat berikutnya HARUS 003, bukan 001 (yang akan
    // regresi/mengulang suffix yang sudah pernah dipakai).
    const pelangganSuffix002 = { ...customer(), card_code: 'ABCJKT002' }
    const kandidatHarapan = generateCandidateCardCode({ storeName: 'TOKO A', areaCode: 'JKT', attempt: 2 })
    assert.strictEqual(kandidatHarapan.slice(-3), '003', 'precondition tes: kandidat attempt-index 2 harus suffix 003')

    const hasil = await jalankanSinkronKeSap(pelangganSuffix002, refs(), 1, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNCED')
    assert.strictEqual(hasil.cardCode, kandidatHarapan, 'harus lanjut ke suffix 003 (dari card_code aktual), bukan mengulang ke 001 (dari attemptAwal - 1)')
  })

  test('error jaringan (fetch throw) saat POST -> SYNC_FAILED lewat jalur errJaringan, tetap tercatat di NooSyncLog (pengganti e2e live gateway-failure)', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    let logCalled = false
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') return responGet404()
      throw new Error('ECONNREFUSED')
    })
    t.mock.method(Customer, 'update', async () => [1])
    t.mock.method(NooSyncLog, 'create', async (data) => { logCalled = true; return data })

    const hasil = await jalankanSinkronKeSap(customer(), refs(), 1, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNC_FAILED')
    assert.strictEqual(logCalled, true, 'kegagalan jaringan tetap harus tercatat di NooSyncLog')
  })

})
