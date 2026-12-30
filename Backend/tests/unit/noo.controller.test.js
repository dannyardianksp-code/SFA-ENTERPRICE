const { test, describe, beforeEach, afterEach, mock } = require('node:test')
const assert = require('node:assert')
const {
  create,
  getAll,
  getById,
  decide,
  buildBusinessPartnerPayload,
  buildIdempotencyKey,
  validateNooExpansionFields,
  __jalankanSinkronKeSap: jalankanSinkronKeSap,
  __syncingSudahBasi: syncingSudahBasi,
  __BATAS_SYNCING_BASI_MS: BATAS_SYNCING_BASI_MS,
  __arAccountForBranch: arAccountForBranch,
  __jenisCustomerForPkp: jenisCustomerForPkp,
  __pkpLabelForSap: pkpLabelForSap,
  __idtkuFor: idtkuFor,
} = require('../../src/controllers/noo.controller')
const Customer = require('../../src/models/customer.model')
const Channel = require('../../src/models/channel.model')
const Area = require('../../src/models/area.model')
const CustomerGroup = require('../../src/models/customerGroup.model')
const User = require('../../src/models/user.model')
const PaymentTerms = require('../../src/models/paymentTerms.model')
const NooSyncLog = require('../../src/models/nooSyncLog.model')
const db = require('../../src/config/database')
const { generateCandidateCardCode } = require('../../src/utils/sapCardCode.util')
const fileGateway = require('../../src/services/fileGateway.service')

/** Response Express palsu -- cukup untuk membaca status/body yang dibalas controller. */
const buatRes = () => {
  const res = {}
  res.status = (code) => { res.statusCode = code; return res }
  res.json = (body) => { res.body = body; res.statusCode ??= 200; return res }
  return res
}

describe('buildIdempotencyKey', () => {
  test('format persis noo-{id}-attempt-{n}', () => {
    assert.strictEqual(buildIdempotencyKey(42, 1), 'noo-42-attempt-1')
  })
})

// Task 5, Step 1: tiga helper murni (arAccountForBranch/jenisCustomerForPkp/
// idtkuFor) -- table-driven, kode helper-nya sendiri persis dari brief.
describe('arAccountForBranch', () => {
  for (const [branch, akun] of [
    ['JAKARTA', '1130100-000-000'],
    ['BANDUNG', '1130200-000-000'],
  ]) {
    test(`${branch} -> ${akun}`, () => {
      assert.strictEqual(arAccountForBranch(branch), akun)
    })
  }

  test('branch tidak dikenal -> null', () => {
    assert.strictEqual(arAccountForBranch('SURABAYA'), null)
  })
})

// Ground truth dari pemilik SAP (2026-12-29): U_IDU_JenisCustomer cuma
// boleh "01" Perorangan / "02" Badan Usaha -- teks penuh ("Badan
// Usaha"/"Perorangan") ditolak SAP ("Value too long").
describe('jenisCustomerForPkp', () => {
  test("pkp_status='PKP' -> '01'", () => {
    assert.strictEqual(jenisCustomerForPkp('PKP'), '01')
  })

  test("pkp_status='NON_PKP' -> '02'", () => {
    assert.strictEqual(jenisCustomerForPkp('NON_PKP'), '02')
  })
})

// Ground truth dari pemilik SAP (2026-12-29): U_PKP isinya "PKP" / "Non
// PKP" (spasi, tanpa underscore) -- beda dari enum pkp_status kita
// ('PKP'/'NON_PKP').
describe('pkpLabelForSap', () => {
  test("pkp_status='PKP' -> 'PKP'", () => {
    assert.strictEqual(pkpLabelForSap('PKP'), 'PKP')
  })

  test("pkp_status='NON_PKP' -> 'Non PKP'", () => {
    assert.strictEqual(pkpLabelForSap('NON_PKP'), 'Non PKP')
  })
})

describe('idtkuFor', () => {
  test('npwpNumber terisi -> npwpNumber + 000000', () => {
    assert.strictEqual(idtkuFor('01.234.567.8-901.000'), '01.234.567.8-901.000000000')
  })

  test('npwpNumber null -> 000000', () => {
    assert.strictEqual(idtkuFor(null), '000000')
  })

  test('npwpNumber undefined -> 000000', () => {
    assert.strictEqual(idtkuFor(undefined), '000000')
  })

  test('npwpNumber string kosong -> 000000', () => {
    assert.strictEqual(idtkuFor(''), '000000')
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
  })

  // Task 5, Step 7: shape lengkap -- customer berisi SEMUA field baru
  // (branch/sub_group/tax identity/credit/debt), refs berisi
  // paymentTerms + channel.list_num + area.rayon/wilayah.
  //
  // Final review: field top-level dikoreksi ke nama PERSIS skema
  // openapi.json gateway SAP sungguhan (camelCase, bukan PascalCase) --
  // priceList/creditLimit/commitmentLimit/npwp, TANPA GroupNum (gateway
  // ini tidak punya field payment-terms sama sekali) dan TANPA
  // udf.LicTradNum (bukan key yang di-whitelist gateway ini).
  test('customer & refs lengkap -> semua key SAP BusinessPartner baru terisi persis', () => {
    const payload = buildBusinessPartnerPayload(
      {
        card_code: 'ABCJKT001',
        name: 'TOKO A',
        address: 'JL A',
        phone: '0812',
        branch: 'JAKARTA',
        sub_group: 'RITEL',
        kelurahan: 'Kel A',
        kecamatan: 'Kec A',
        kabupaten: 'Kab A',
        pkp_status: 'PKP',
        nik: '1234567890123456',
        npwp_number: '01.234.567.8-901.000',
        npwp_nama: 'PT CONTOH',
        npwp_alamat: 'JL CONTOH NO 1',
        credit_line: 5000000,
        debt_line: 1000000,
      },
      {
        channel: { code: 'GT', sap_group_code: 102, list_num: 7 },
        area: { code: 'JKT', rayon: 'R1', wilayah: 'W1' },
        customerGroup: { code: 'REG' },
        submitter: { sap_slpcode: 'S001' },
        paymentTerms: { group_num: 3 },
      }
    )

    assert.strictEqual(payload.GroupNum, undefined, 'gateway ini tidak punya field payment-terms sama sekali')
    assert.strictEqual(payload.priceList, 7)
    assert.strictEqual(payload.creditLimit, 5000000)
    assert.strictEqual(payload.commitmentLimit, 1000000)
    assert.strictEqual(payload.arAccount, '1130100-000-000')
    assert.strictEqual(payload.npwp, '01.234.567.8-901.000')

    assert.strictEqual(payload.udf.U_Branch, 'JAKARTA')
    assert.strictEqual(payload.udf.U_Sub_Group1, 'Ritel', 'harus LABEL, bukan enum RITEL')
    assert.strictEqual(payload.udf.U_Kelurahan, 'Kel A')
    assert.strictEqual(payload.udf.U_Kecamatan, 'Kec A')
    assert.strictEqual(payload.udf.U_Kabupaten, 'Kab A')
    assert.strictEqual(payload.udf.U_PKP, 'PKP')
    assert.strictEqual(payload.udf.U_IDU_NIK, '1234567890123456')
    assert.strictEqual(payload.udf.LicTradNum, undefined, 'bukan key whitelist udf gateway ini')
    assert.strictEqual(payload.udf.U_IDU_NamaNPWP, 'PT CONTOH')
    assert.strictEqual(payload.udf.U_IDU_AlmtNPWP, 'JL CONTOH NO 1')
    assert.strictEqual(payload.udf.U_IDU_JenisCustomer, '01', 'ground truth SAP: kode "01" Badan Usaha, bukan teks penuh')
    assert.strictEqual(payload.udf.U_IDU_IDTKU, '01.234.567.8-901.000000000')
    assert.strictEqual(payload.udf.U_Rayon, 'R1')
    assert.strictEqual(payload.udf.U_Wilayah, 'W1')
  })

  test('pkp_status=NON_PKP -> U_PKP "Non PKP" (spasi, tanpa underscore) dan U_IDU_JenisCustomer "02"', () => {
    const payload = buildBusinessPartnerPayload(
      { card_code: 'ABCJKT001', name: 'TOKO A', address: 'JL A', phone: '0812', pkp_status: 'NON_PKP' },
      {
        channel: { code: 'GT', sap_group_code: 102 },
        area: { code: 'JKT' },
        customerGroup: { code: 'REG' },
        submitter: { sap_slpcode: 'S001' },
      }
    )
    assert.strictEqual(payload.udf.U_PKP, 'Non PKP')
    assert.strictEqual(payload.udf.U_IDU_JenisCustomer, '02')
  })

  // Final review #3: DECIMAL (credit_line/debt_line) dibaca balik sebagai
  // STRING oleh mysql2/Sequelize setelah retry re-fetch baris dari DB --
  // creditLimit/commitmentLimit harus tetap JS number, bukan string, atau
  // gateway yang validasi tipe bisa menolaknya.
  test('credit_line/debt_line berupa string (shape hasil retry re-fetch DB) -> creditLimit/commitmentLimit tetap number', () => {
    const payload = buildBusinessPartnerPayload(
      {
        card_code: 'ABCJKT001',
        name: 'TOKO A',
        address: 'JL A',
        phone: '0812',
        credit_line: '5000000.00',
        debt_line: '1000000.00',
      },
      {
        channel: { code: 'GT', sap_group_code: 102 },
        area: { code: 'JKT' },
        customerGroup: { code: 'REG' },
        submitter: { sap_slpcode: 'S001' },
      }
    )

    assert.strictEqual(payload.creditLimit, 5000000)
    assert.strictEqual(payload.commitmentLimit, 1000000)
    assert.strictEqual(typeof payload.creditLimit, 'number')
    assert.strictEqual(typeof payload.commitmentLimit, 'number')
  })

  // Ground truth dari panggilan nyata ke gateway SAP sungguhan
  // (2026-12-29): field opsional yang dikirim `null` ditolak gateway
  // ("harus berupa teks"/"harus berupa angka") -- opsional di validator
  // gateway berarti BOLEH TIDAK DIKIRIM, bukan boleh null. Jadi key-nya
  // harus benar-benar hilang dari payload, bukan diisi null.
  test('customer.phone null -> payload tidak punya key phone sama sekali', () => {
    const payload = buildBusinessPartnerPayload(
      { card_code: 'ABCJKT001', name: 'TOKO A', address: 'JL A', phone: null },
      {
        channel: { code: 'GT', sap_group_code: 102 },
        area: { code: 'JKT' },
        customerGroup: { code: 'REG' },
        submitter: { sap_slpcode: 'S001' },
      }
    )
    assert.strictEqual('phone' in payload, false)
  })

  test('customer.npwp_number null -> payload tidak punya key npwp sama sekali', () => {
    const payload = buildBusinessPartnerPayload(
      { card_code: 'ABCJKT001', name: 'TOKO A', address: 'JL A', phone: '0812', npwp_number: null },
      {
        channel: { code: 'GT', sap_group_code: 102 },
        area: { code: 'JKT' },
        customerGroup: { code: 'REG' },
        submitter: { sap_slpcode: 'S001' },
      }
    )
    assert.strictEqual('npwp' in payload, false)
  })

  test('channel.list_num null -> payload tidak punya key priceList sama sekali', () => {
    const payload = buildBusinessPartnerPayload(
      { card_code: 'ABCJKT001', name: 'TOKO A', address: 'JL A', phone: '0812' },
      {
        channel: { code: 'GT', sap_group_code: 102, list_num: null },
        area: { code: 'JKT' },
        customerGroup: { code: 'REG' },
        submitter: { sap_slpcode: 'S001' },
      }
    )
    assert.strictEqual('priceList' in payload, false)
  })

  // Ground truth sama: gateway create menolak shipTo/billTo TOTAL
  // ("tidak diizinkan"), bukan cuma soal tipe/bentuknya -- jadi field
  // ini tidak pernah dikirim, berapa pun isi address-nya.
  test('payload tidak pernah menyertakan shipTo/billTo -- gateway create menolak keduanya', () => {
    const payload = buildBusinessPartnerPayload(
      { card_code: 'ABCJKT001', name: 'TOKO A', address: 'JL A', phone: '0812' },
      {
        channel: { code: 'GT', sap_group_code: 102 },
        area: { code: 'JKT' },
        customerGroup: { code: 'REG' },
        submitter: { sap_slpcode: 'S001' },
      }
    )
    assert.strictEqual('shipTo' in payload, false)
    assert.strictEqual('billTo' in payload, false)
  })
})

describe('validateNooExpansionFields', () => {

  // Payload lengkap dan sah (truth table brief Task 3) -- tiap tes
  // mem-patch field yang ingin diperiksa, sisanya tetap valid supaya
  // errornya cuma datang dari satu field yang diuji.
  const payloadValid = (patch = {}) => ({
    branch: 'JAKARTA',
    sub_group: 'RITEL',
    payment_term_id: 1,
    kelurahan: 'Kel A',
    kecamatan: 'Kec A',
    kabupaten: 'Kab A',
    pkp_status: 'NON_PKP',
    nik: '1234567890123456',
    ...patch,
  })

  test('payload lengkap & sah -> tidak ada error', () => {
    const { errors } = validateNooExpansionFields(payloadValid())
    assert.deepStrictEqual(errors, [])
  })

  test('branch tidak dikirim -> error', () => {
    const { errors } = validateNooExpansionFields(payloadValid({ branch: undefined }))
    assert.ok(errors.length > 0)
  })

  test('branch nilai tidak valid (bukan BANDUNG/JAKARTA) -> error', () => {
    const { errors } = validateNooExpansionFields(payloadValid({ branch: 'SURABAYA' }))
    assert.ok(errors.length > 0)
  })

  test('sub_group tidak dikirim -> error', () => {
    const { errors } = validateNooExpansionFields(payloadValid({ sub_group: undefined }))
    assert.ok(errors.length > 0)
  })

  test('sub_group nilai tidak valid -> error', () => {
    const { errors } = validateNooExpansionFields(payloadValid({ sub_group: 'RETAIL' }))
    assert.ok(errors.length > 0)
  })

  test('payment_term_id tidak dikirim -> error', () => {
    const { errors } = validateNooExpansionFields(payloadValid({ payment_term_id: undefined }))
    assert.ok(errors.length > 0)
  })

  test('payment_term_id bukan positive int -> error', () => {
    const { errors } = validateNooExpansionFields(payloadValid({ payment_term_id: -1 }))
    assert.ok(errors.length > 0)
  })

  test('payment_term_id sah -> lolos ke values.paymentTermId sebagai angka, DB existence check bukan tanggung jawab fungsi ini', () => {
    const { errors, values } = validateNooExpansionFields(payloadValid({ payment_term_id: '7' }))
    assert.deepStrictEqual(errors, [])
    assert.strictEqual(values.paymentTermId, 7)
  })

  for (const field of ['kelurahan', 'kecamatan', 'kabupaten']) {
    test(`${field} kosong -> error`, () => {
      const { errors } = validateNooExpansionFields(payloadValid({ [field]: '  ' }))
      assert.ok(errors.length > 0)
    })
  }

  test('pkp_status tidak dikirim -> error', () => {
    const { errors } = validateNooExpansionFields(payloadValid({ pkp_status: undefined, nik: undefined }))
    assert.ok(errors.length > 0)
  })

  test('pkp_status nilai tidak valid -> error', () => {
    const { errors } = validateNooExpansionFields(payloadValid({ pkp_status: 'LAINNYA', nik: undefined }))
    assert.ok(errors.length > 0)
  })

  test('pkp_status=NON_PKP tanpa nik -> error', () => {
    const { errors } = validateNooExpansionFields(
      payloadValid({ pkp_status: 'NON_PKP', nik: undefined })
    )
    assert.ok(errors.length > 0)
  })

  test('pkp_status=NON_PKP dengan nik dan tanpa field npwp -> lolos', () => {
    const { errors } = validateNooExpansionFields(
      payloadValid({ pkp_status: 'NON_PKP', nik: '1234567890123456' })
    )
    assert.deepStrictEqual(errors, [])
  })

  test('pkp_status=PKP tanpa field npwp -> error', () => {
    const { errors } = validateNooExpansionFields(
      payloadValid({ pkp_status: 'PKP', nik: undefined })
    )
    assert.ok(errors.length > 0)
  })

  test('pkp_status=PKP dengan ketiga field npwp dan tanpa nik -> lolos', () => {
    const { errors } = validateNooExpansionFields(
      payloadValid({
        pkp_status: 'PKP',
        nik: undefined,
        npwp_number: '01.234.567.8-901.000',
        npwp_nama: 'PT CONTOH',
        npwp_alamat: 'JL CONTOH NO 1',
      })
    )
    assert.deepStrictEqual(errors, [])
  })

  test('pkp_status=PKP dengan sebagian field npwp saja -> error', () => {
    const { errors } = validateNooExpansionFields(
      payloadValid({
        pkp_status: 'PKP',
        nik: undefined,
        npwp_number: '01.234.567.8-901.000',
      })
    )
    assert.ok(errors.length > 0)
  })

  // Final review #2: pkp_status=NON_PKP dengan npwp leftover -> npwp_* HARUS
  // dibuang jadi null di values (bukan error) -- NON_PKP tidak boleh
  // menyimpan/mengirim NPWP ke SAP walau raw body-nya terlanjur mengirim.
  test('pkp_status=NON_PKP dengan npwp_* leftover di body -> values.npwp* null', () => {
    const { errors, values } = validateNooExpansionFields(
      payloadValid({
        pkp_status: 'NON_PKP',
        nik: '1234567890123456',
        npwp_number: '01.234.567.8-901.000',
        npwp_nama: 'PT CONTOH',
        npwp_alamat: 'JL CONTOH NO 1',
      })
    )
    assert.deepStrictEqual(errors, [])
    assert.strictEqual(values.npwpNumber, null)
    assert.strictEqual(values.npwpNama, null)
    assert.strictEqual(values.npwpAlamat, null)
    assert.strictEqual(values.nik, '1234567890123456', 'nik milik NON_PKP tetap diteruskan')
  })

  // Final review #2: pkp_status=PKP dengan nik leftover -> nik HARUS dibuang
  // jadi null di values (bukan error) -- PKP tidak boleh menyimpan NIK.
  test('pkp_status=PKP dengan nik leftover di body -> values.nik null', () => {
    const { errors, values } = validateNooExpansionFields(
      payloadValid({
        pkp_status: 'PKP',
        nik: '1234567890123456',
        npwp_number: '01.234.567.8-901.000',
        npwp_nama: 'PT CONTOH',
        npwp_alamat: 'JL CONTOH NO 1',
      })
    )
    assert.deepStrictEqual(errors, [])
    assert.strictEqual(values.nik, null)
    assert.strictEqual(values.npwpNumber, '01.234.567.8-901.000', 'npwp milik PKP tetap diteruskan')
    assert.strictEqual(values.npwpNama, 'PT CONTOH')
    assert.strictEqual(values.npwpAlamat, 'JL CONTOH NO 1')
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

  // Yang dibaca controller dari DB: riwayat noo_sync_logs dan suffix
  // card_code tertinggi di tabel customers. Tes cukup menimpa variabelnya.
  let logs
  let suffixLokal

  /** Baris noo_sync_logs; default-nya timeout (mungkin sudah sampai SAP). */
  const log = (attempt, patch = {}, { cust = customer(), ref = refs() } = {}) => ({
    attempt_number: attempt,
    request_payload: buildBusinessPartnerPayload(cust, ref),
    response_status: null,
    response_body: null,
    ...patch,
  })

  const DITOLAK = { response_status: 400, response_body: { code: 'VALIDATION' } }

  beforeEach(() => {
    logs = [log(1)]
    suffixLokal = 0
    mock.method(NooSyncLog, 'findAll', async () => logs)
    mock.method(db, 'query', async () => [{ maxSuffix: suffixLokal }])
  })

  afterEach(() => mock.restoreAll())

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

    const kandidatHarapan = generateCandidateCardCode({ channelCode: 'GT', areaCode: 'JKT', attempt: 1 })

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
    const kandidatYangDiskip = generateCandidateCardCode({ channelCode: 'GT', areaCode: 'JKT', attempt: 1 })
    const kandidatHarapan = generateCandidateCardCode({ channelCode: 'GT', areaCode: 'JKT', attempt: 2 })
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

  test('heuristik kepemilikan tiga-keadaan: slpcode+nama cocok TAPI telepon/alamat beda, log attempt HILANG -> UNKNOWN (bukan FOREIGN), SYNC_FAILED, TIDAK bump', async (t) => {
    logs = []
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

  test('heuristik kepemilikan tiga-keadaan: tidak ada phone/address di kedua sisi, log attempt HILANG -> UNKNOWN, SYNC_FAILED, TIDAK bump', async (t) => {
    logs = []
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
    const kandidatHarapan = generateCandidateCardCode({ channelCode: 'GT', areaCode: 'JKT', attempt: 2 })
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

  // ---- Bukti kepemilikan dari payload yang TERKIRIM (noo_sync_logs) ----

  /** Menjalankan 1 retry (attemptAwal=2) yang kena 422; BP di SAP = `bp`. */
  const retryKenaCollision = async (t, { bp, cust = customer(), ref = refs(), attemptAwal = 2 }) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'

    const post = []
    let getCount = 0
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') {
        getCount += 1
        return new Response(JSON.stringify(bp), { status: 200 })
      }
      post.push({ body: JSON.parse(opts.body), key: opts.headers['Idempotency-Key'] })
      return post.length === 1
        ? responPost422Collision()
        : new Response(JSON.stringify({ name: cust.name }), { status: 201 })
    })
    t.mock.method(Customer, 'update', async () => [1])
    t.mock.method(NooSyncLog, 'create', async () => ({}))

    const hasil = await jalankanSinkronKeSap(cust, ref, attemptAwal, aktor)
    return { hasil, post, getCount }
  }

  const tanpaKontak = () => ({ ...customer(), phone: null, address: null })

  // BP yang dibuat attempt 1, dengan data SAAT ITU.
  const BP_SENDIRI = { name: 'TOKO A', phone: '0812', shipTo: [{ street: 'JL A' }], udf: { U_IDU_CC_SALESMAN: 'S001' } }
  const BP_SENDIRI_TANPA_KONTAK = { name: 'TOKO A', udf: { U_IDU_CC_SALESMAN: 'S001' } }
  const BP_ASING = { name: 'ABC MART', phone: '0877', udf: { U_IDU_CC_SALESMAN: 'S777' } }

  const SKENARIO = {
    'tidak ada yang diedit': {},
    'nama diedit': { cust: { ...customer(), name: 'TOKO A JAYA' } },
    'slpcode diedit': { ref: { ...refs(), submitter: { sap_slpcode: 'S002' } } },
    'telepon+alamat diedit': { cust: { ...customer(), phone: '0899', address: 'JL BARU' } },
    'tanpa telepon/alamat': { cust: tanpaKontak(), terkirim: { cust: tanpaKontak() }, bpSendiri: BP_SENDIRI_TANPA_KONTAK },
  }

  for (const [nama, { cust, ref, terkirim, bpSendiri = BP_SENDIRI }] of Object.entries(SKENARIO)) {

    test(`attempt 1 timeout tercatat, ${nama}: BP sendiri -> SYNCED tanpa bump`, async (t) => {
      logs = [log(1, {}, terkirim)]
      const { hasil, post } = await retryKenaCollision(t, { bp: bpSendiri, cust, ref })

      assert.strictEqual(hasil.finalStatus, 'SYNCED')
      assert.strictEqual(hasil.cardCode, 'ABCJKT001')
      assert.strictEqual(post.length, 1, 'POST kedua = BusinessPartner dobel')
    })

    test(`attempt 1 timeout tercatat, ${nama}: BP asing -> bump`, async (t) => {
      logs = [log(1, {}, terkirim)]
      const { hasil, post } = await retryKenaCollision(t, { bp: BP_ASING, cust, ref })

      assert.strictEqual(hasil.finalStatus, 'SYNCED')
      assert.strictEqual(post.length, 2)
      assert.notStrictEqual(hasil.cardCode, 'ABCJKT001')
    })

    test(`log attempt 1 HILANG, ${nama}: BP asing -> SYNC_FAILED, tidak pernah dibaca FOREIGN`, async (t) => {
      logs = []
      const { hasil, post } = await retryKenaCollision(t, { bp: BP_ASING, cust, ref })

      assert.strictEqual(hasil.finalStatus, 'SYNC_FAILED')
      assert.strictEqual(post.length, 1)
    })

    test(`log attempt 1 HILANG, ${nama}: BP sendiri -> tidak pernah bump`, async (t) => {
      logs = []
      const { hasil, post } = await retryKenaCollision(t, { bp: bpSendiri, cust, ref })

      // Hanya kecocokan PENUH dengan data sekarang yang cukup buat OWN.
      assert.strictEqual(hasil.finalStatus, nama === 'tidak ada yang diedit' ? 'SYNCED' : 'SYNC_FAILED')
      assert.strictEqual(hasil.cardCode, 'ABCJKT001')
      assert.strictEqual(post.length, 1)
    })

    for (const [jenis, bp] of [['mirip milik sendiri', bpSendiri], ['asing', BP_ASING]]) {
      test(`attempt 1 pasti ditolak, ${nama}: BP ${jenis} -> mustahil buatan kita, bump tanpa GET`, async (t) => {
        logs = [log(1, DITOLAK, terkirim)]
        const { hasil, post, getCount } = await retryKenaCollision(t, { bp, cust, ref })

        assert.strictEqual(hasil.finalStatus, 'SYNCED')
        assert.strictEqual(post.length, 2)
        assert.strictEqual(getCount, 0)
      })
    }

  }

  test('dry-run tercatat = pasti tidak menulis ke SAP -> bump; 2xx TANPA penanda dryRun = mungkin menulis -> cek kepemilikan', async (t) => {
    logs = [log(1, { response_status: 200, response_body: { dryRun: true, payload: {} } })]
    const dry = await retryKenaCollision(t, { bp: BP_SENDIRI })
    assert.strictEqual(dry.post.length, 2)
    t.mock.restoreAll()

    logs = [log(1, { response_status: 201, response_body: { cardCode: 'ABCJKT001' } })]
    const sukses = await retryKenaCollision(t, { bp: BP_SENDIRI })
    assert.strictEqual(sukses.post.length, 1)
    assert.strictEqual(sukses.hasil.finalStatus, 'SYNCED')
  })

  test('status 5xx tercatat dianggap mungkin sampai SAP -> tidak bump untuk BP sendiri', async (t) => {
    logs = [log(1, { response_status: 502, response_body: { code: 'SAP_AUTH' } })]
    const { hasil, post } = await retryKenaCollision(t, { bp: BP_SENDIRI, cust: { ...customer(), name: 'TOKO A JAYA' } })
    assert.strictEqual(hasil.finalStatus, 'SYNCED')
    assert.strictEqual(post.length, 1)
  })

  test('dua attempt tak pasti dengan nama berbeda: BP cocok salah satu -> OWN, bukan FOREIGN karena beda dari yang lain', async (t) => {
    const jaya = { ...customer(), name: 'TOKO A JAYA' }
    logs = [log(1), log(2, {}, { cust: jaya })]
    const { hasil, post } = await retryKenaCollision(t, { bp: BP_SENDIRI, cust: jaya, attemptAwal: 3 })
    assert.strictEqual(hasil.finalStatus, 'SYNCED')
    assert.strictEqual(post.length, 1)
  })

  test('attempt tak pasti untuk CardCode LAIN bukan bukti untuk CardCode ini -> bump', async (t) => {
    logs = [log(1, {}, { cust: { ...customer(), card_code: 'XYZJKT009' } })]
    const { post, getCount } = await retryKenaCollision(t, { bp: BP_SENDIRI })
    assert.strictEqual(post.length, 2)
    assert.strictEqual(getCount, 0)
  })

  test('sebagian log hilang (attempt 2) -> tetap tidak pernah FOREIGN', async (t) => {
    logs = [log(1, DITOLAK)]
    const { hasil, post } = await retryKenaCollision(t, { bp: BP_ASING, attemptAwal: 3 })
    assert.strictEqual(hasil.finalStatus, 'SYNC_FAILED')
    assert.strictEqual(post.length, 1)
  })

  test('gagal membaca riwayat -> diperlakukan sebagai log hilang, tidak bump dan tidak melempar', async (t) => {
    t.mock.method(NooSyncLog, 'findAll', async () => { throw new Error('db putus') })
    const { hasil, post } = await retryKenaCollision(t, { bp: BP_ASING })
    assert.strictEqual(hasil.finalStatus, 'SYNC_FAILED')
    assert.strictEqual(post.length, 1)
  })

  test('kolom JSON berupa string (MariaDB) tetap terbaca', async (t) => {
    const l = log(1)
    logs = [{ ...l, request_payload: JSON.stringify(l.request_payload) }]
    const { hasil } = await retryKenaCollision(t, { bp: BP_SENDIRI, cust: { ...customer(), name: 'TOKO A JAYA' } })
    assert.strictEqual(hasil.finalStatus, 'SYNCED')
    assert.strictEqual(hasil.cardCode, 'ABCJKT001')
  })

  for (const [nama, bp] of [
    ['nama BP spasi doang', { ...BP_SENDIRI, name: '   ' }],
    ['nama BP null', { ...BP_SENDIRI, name: null }],
    ['BP kosong {}', {}],
  ]) {
    test(`${nama} -> tidak ada data, UNKNOWN, tidak bump`, async (t) => {
      const { hasil, post } = await retryKenaCollision(t, { bp })
      assert.strictEqual(hasil.finalStatus, 'SYNC_FAILED')
      assert.strictEqual(post.length, 1)
    })
  }

  // ---- C1: titik mulai bump ----

  test('bump saat 002-004 sudah dipakai lokal -> langsung 005', async (t) => {
    suffixLokal = 4
    logs = []
    const { hasil } = await retryKenaCollision(t, { bp: BP_ASING, attemptAwal: 1 })
    assert.strictEqual(hasil.finalStatus, 'SYNCED')
    assert.strictEqual(hasil.cardCode, generateCandidateCardCode({ channelCode: 'GT', areaCode: 'JKT', attempt: 4 }))
    assert.strictEqual(hasil.cardCode.slice(-3), '005')
  })

  test('semua percobaan lokal kalah balapan -> SYNC_FAILED, attempt TIDAK naik (tidak ada POST, tidak akan ada log)', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    t.mock.method(globalThis, 'fetch', async () => responPost422Collision())
    t.mock.method(NooSyncLog, 'create', async () => ({}))
    let tulis = 0
    t.mock.method(Customer, 'update', async () => {
      tulis += 1
      throw Object.assign(new Error('dup'), { name: 'SequelizeUniqueConstraintError' })
    })

    const hasil = await jalankanSinkronKeSap(customer(), refs(), 1, aktor)

    assert.strictEqual(hasil.finalStatus, 'SYNC_FAILED')
    assert.strictEqual(hasil.attempt, 1)
    assert.strictEqual(tulis, 3)
  })

  // ---- I2: jatah bump per request ----

  test('noo_sync_attempts sudah tinggi -> collision asing tetap bisa bump, idempotency key tetap maju', async (t) => {
    logs = Array.from({ length: 9 }, (_, i) => log(i + 1, DITOLAK))
    const { hasil, post } = await retryKenaCollision(t, { bp: BP_ASING, attemptAwal: 10 })

    assert.strictEqual(hasil.finalStatus, 'SYNCED')
    assert.strictEqual(hasil.attempt, 11)
    assert.deepStrictEqual(post.map((p) => p.key), ['noo-1-attempt-10', 'noo-1-attempt-11'])
  })

  for (const pesan of [
    'Sales employee does not exist',
    "Sales employee doesn't exist",
    'Group code not exist',
  ]) {
    test(`422 "${pesan}" adalah error mapping -> SYNC_FAILED tanpa bump`, async (t) => {
      process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
      process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
      let postCount = 0
      t.mock.method(globalThis, 'fetch', async () => {
        postCount += 1
        return new Response(JSON.stringify({ code: 'SAP_BUSINESS_ERROR', sap: { code: '-1', message: pesan } }), { status: 422 })
      })
      t.mock.method(Customer, 'update', async () => [1])
      t.mock.method(NooSyncLog, 'create', async () => ({}))

      const hasil = await jalankanSinkronKeSap(customer(), refs(), 1, aktor)

      assert.strictEqual(hasil.finalStatus, 'SYNC_FAILED')
      assert.strictEqual(hasil.errorMessage, pesan)
      assert.strictEqual(postCount, 1)
    })
  }

  for (const pesan of ['This entry already exists in the following tables', 'CardCode exists', 'Duplicate CardCode']) {
    test(`422 "${pesan}" tetap dikenali sebagai collision -> bump`, async (t) => {
      process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
      process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
      let postCount = 0
      t.mock.method(globalThis, 'fetch', async () => {
        postCount += 1
        return postCount === 1
          ? new Response(JSON.stringify({ code: 'SAP_BUSINESS_ERROR', sap: { message: pesan } }), { status: 422 })
          : new Response(JSON.stringify({ name: 'TOKO A' }), { status: 201 })
      })
      t.mock.method(Customer, 'update', async () => [1])
      t.mock.method(NooSyncLog, 'create', async () => ({}))

      const hasil = await jalankanSinkronKeSap(customer(), refs(), 1, aktor)

      assert.strictEqual(hasil.finalStatus, 'SYNCED')
      assert.strictEqual(postCount, 2)
    })
  }

  test('log dry-run menyimpan penanda dryRun', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    t.mock.method(globalThis, 'fetch', async () =>
      new Response(JSON.stringify({ dryRun: true, payload: { cardCode: 'ABCJKT001' } }), { status: 200 }))
    let tersimpan
    t.mock.method(NooSyncLog, 'create', async (d) => { tersimpan = d })

    await jalankanSinkronKeSap(customer(), refs(), 1, aktor)

    assert.deepStrictEqual(tersimpan.response_body, { dryRun: true, payload: { cardCode: 'ABCJKT001' } })
  })

})

// Task 4 (brief): foto toko sekarang wajib di POST /api/noo, dan
// noo_photo_url di-resolve jadi signed URL di GET /noo & GET /noo/:id --
// sama pola dengan clock_in_photo_url/clock_out_photo_url di
// attendance.controller.js. exports.create ditolak SEBELUM menyentuh
// DB sama sekali kalau req.file kosong (payload lain sudah lengkap &
// sah), jadi bisa diuji DB-free di sini -- tidak ada tandingannya buat
// resolveNooPhotos selain lewat exports.getAll/exports.getById
// langsung (fungsinya tidak diekspor test-only), jadi Customer.findAll/
// findByPk dan fileGateway.resolveLinks dimock di sini.
describe('POST /api/noo -- foto wajib (unit, DB-free)', () => {

  const bodyLengkapSah = (patch = {}) => ({
    name: 'TOKO A',
    customer_group_id: 1,
    area_id: 1,
    channel_id: 1,
    latitude: '-6.2',
    longitude: '106.8',
    location_accuracy: 10,
    branch: 'JAKARTA',
    sub_group: 'RITEL',
    payment_term_id: 1,
    kelurahan: 'Kel A',
    kecamatan: 'Kec A',
    kabupaten: 'Kab A',
    pkp_status: 'NON_PKP',
    nik: '1234567890123456',
    ...patch,
  })

  test('role FIELD_ROLES, payload lengkap & sah, TANPA req.file -> 400, pesan menyebut foto', async () => {
    const req = { body: bodyLengkapSah(), user: { id: 1, role: 'MD' }, file: undefined }
    const res = buatRes()

    await create(req, res)

    assert.strictEqual(res.statusCode, 400, JSON.stringify(res.body))
    assert.match(res.body.message, /[Ff]oto/)
  })

  test('payload tidak lengkap (branch kosong) DAN tanpa foto -> error validasi payload duluan, bukan error foto', async () => {
    const req = { body: bodyLengkapSah({ branch: undefined }), user: { id: 1, role: 'MD' }, file: undefined }
    const res = buatRes()

    await create(req, res)

    assert.strictEqual(res.statusCode, 400)
    assert.match(res.body.message, /[Bb]ranch/)
  })

  test('role bukan FIELD_ROLES -> 403 duluan, bukan ditolak karena foto', async () => {
    const req = { body: bodyLengkapSah(), user: { id: 1, role: 'SUPERVISOR' }, file: undefined }
    const res = buatRes()

    await create(req, res)

    assert.strictEqual(res.statusCode, 403)
  })

})

// Brief Task 6: credit_line/debt_line, dibaca HANYA saat action === 'APPROVE',
// divalidasi SEBELUM transaksi pertama dibuka sama sekali.
describe('POST /noo/:id/decide -- validasi credit_line/debt_line (unit, DB-free)', () => {

  // role ADMINISTRATOR: lolos gerbang PLAN_WRITER_ROLES DAN termasuk
  // UNRESTRICTED_ROLES -- resolveSubordinateUserIds pulang null TANPA
  // query apa pun (lihat access.util.js). Jadi request di bawah ini
  // berhenti persis di validasi credit_line/debt_line, SEBELUM baris kode
  // mana pun yang menyentuh Customer/db.transaction/model lain dieksekusi
  // -- genuin DB-free, bukan cuma "kebetulan tidak dicek".
  const reqApprove = (patch = {}) => ({
    params: { id: 1 },
    user: { id: 1, role: 'ADMINISTRATOR' },
    body: { action: 'APPROVE', ...patch },
  })

  // Spy (bukan cuma mock DIAM) di db.transaction -- membuktikan "zero side
  // effects" sebagai ASERSI, bukan cuma argumen di komentar: kalau validasi
  // ini suatu saat pindah ke SETELAH db.transaction dibuka (mis. tergeser
  // ke tepat sebelum customer.update()), spy ini akan mencatat >=1
  // panggilan dan tes GAGAL, walau HTTP responsenya kebetulan masih 400.
  test('credit_line negatif -> 400, db.transaction TIDAK PERNAH dipanggil', async (t) => {
    const txSpy = t.mock.method(db, 'transaction', async () => {})
    const res = buatRes()

    await decide(reqApprove({ credit_line: -1 }), res)

    assert.strictEqual(res.statusCode, 400, JSON.stringify(res.body))
    assert.match(res.body.message, /credit_line/)
    assert.strictEqual(txSpy.mock.calls.length, 0, 'validasi harus menolak SEBELUM transaksi dibuka')
  })

  test('debt_line negatif -> 400, db.transaction TIDAK PERNAH dipanggil', async (t) => {
    const txSpy = t.mock.method(db, 'transaction', async () => {})
    const res = buatRes()

    await decide(reqApprove({ debt_line: -1 }), res)

    assert.strictEqual(res.statusCode, 400, JSON.stringify(res.body))
    assert.match(res.body.message, /debt_line/)
    assert.strictEqual(txSpy.mock.calls.length, 0, 'validasi harus menolak SEBELUM transaksi dibuka')
  })

  test('credit_line bukan angka -> 400, db.transaction TIDAK PERNAH dipanggil', async (t) => {
    const txSpy = t.mock.method(db, 'transaction', async () => {})
    const res = buatRes()

    await decide(reqApprove({ credit_line: 'abc' }), res)

    assert.strictEqual(res.statusCode, 400, JSON.stringify(res.body))
    assert.match(res.body.message, /credit_line/)
    assert.strictEqual(txSpy.mock.calls.length, 0, 'validasi harus menolak SEBELUM transaksi dibuka')
  })

  test('debt_line bukan angka -> 400, db.transaction TIDAK PERNAH dipanggil', async (t) => {
    const txSpy = t.mock.method(db, 'transaction', async () => {})
    const res = buatRes()

    await decide(reqApprove({ debt_line: 'abc' }), res)

    assert.strictEqual(res.statusCode, 400, JSON.stringify(res.body))
    assert.match(res.body.message, /debt_line/)
    assert.strictEqual(txSpy.mock.calls.length, 0, 'validasi harus menolak SEBELUM transaksi dibuka')
  })

})

// Brief Task 6: credit_line/debt_line harus TERSIMPAN di baris customer
// lewat exports.decide (APPROVE) sungguhan -- bukan cuma lewat fungsi
// murni terpisah, karena brief minta nilainya masuk ke customer.update()
// yang sudah ada. Supaya tetap DB-free (dan TIDAK PERNAH menyentuh
// gateway SAP sungguhan -- lihat catatan di tests/e2e/noo-decide.test.js
// soal kenapa itu sengaja dihindari), SELURUH rantai Sequelize/fetch
// di-mock: db.transaction memanggil langsung kerja-nya dengan transaksi
// palsu, Customer.findByPk mengembalikan SATU objek baris yang sama
// (supaya mutasi customer.update() di transaksi pertama "terlihat" oleh
// transaksi kedua, persis seperti baris sungguhan), dan fetch SELALU throw
// di langkah POST -- jalur errJaringan yang sudah terbukti deterministik
// di describe('jalankanSinkronKeSap', ...) di atas, finalStatus
// SYNC_FAILED tapi HTTP tetap 200 (bentukResponseSinkron). credit_line/
// debt_line HANYA ditulis sekali, di transaksi pertama -- tidak pernah
// disentuh tulisHasilSinkron (transaksi kedua) -- jadi nilainya di baris
// palsu ini membuktikan persis yang diminta brief: default 0 kalau tak
// diisi, persis nilai yang dikirim kalau diisi.
describe('POST /noo/:id/decide -- credit_line/debt_line tersimpan pada APPROVE (unit, full-mock, no real DB/gateway)', () => {

  const fakeT = () => ({
    LOCK: { UPDATE: 'UPDATE' },
    finished: false,
    sequelize: { query: async () => {} },
  })

  const baseCustomerRow = () => {
    const row = {
      id: 1,
      name: 'TOKO A',
      address: 'JL A',
      phone: '0812',
      card_code: 'ABCJKT001',
      channel_id: 1,
      area_id: 1,
      customer_group_id: 1,
      payment_term_id: 1,
      noo_submitted_by: 7,
      noo_sync_attempts: 0,
      sap_sync_status: 'PENDING_APPROVAL',
      // SENGAJA bukan 0 di sini -- supaya tes "default 0" di bawah
      // benar-benar membuktikan customer.update() MENULIS 0, bukan cuma
      // kebetulan nilai awalnya sudah 0 dan tidak tersentuh sama sekali.
      credit_line: 999999,
      debt_line: 888888,
    }
    row.update = async (patch) => { Object.assign(row, patch) }
    return row
  }

  const pasangMocks = (t, customerRow) => {
    t.mock.method(db, 'transaction', async (fn) => fn(fakeT()))
    t.mock.method(Customer, 'findByPk', async () => customerRow)
    t.mock.method(Channel, 'findByPk', async () => ({ code: 'GT', sap_group_code: 102 }))
    t.mock.method(Area, 'findByPk', async () => ({ code: 'JKT' }))
    t.mock.method(CustomerGroup, 'findByPk', async () => ({ code: 'REG' }))
    t.mock.method(User, 'findByPk', async () => ({ sap_slpcode: 'S001' }))
    t.mock.method(PaymentTerms, 'findByPk', async () => ({ group_num: 1 }))
    t.mock.method(NooSyncLog, 'findAll', async () => [])
    t.mock.method(NooSyncLog, 'create', async (data) => data)
    t.mock.method(db, 'query', async () => [{ maxSuffix: 0 }])
    t.mock.method(Customer, 'update', async () => [1])
    // attempt === 1 -> ownership check (GET) tidak dipanggil sama sekali
    // (lihat tes "attempt === 1" di describe jalankanSinkronKeSap di
    // atas); POST SELALU throw -> errJaringan -> SYNC_FAILED, deterministik,
    // tanpa menyentuh gateway sungguhan sama sekali.
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') {
        return new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404 })
      }
      throw new Error('ECONNREFUSED')
    })
  }

  test('tanpa credit_line/debt_line -> default credit_line 500000, debt_line 0, tersimpan di baris customer', async (t) => {
    const customerRow = baseCustomerRow()
    pasangMocks(t, customerRow)
    const res = buatRes()

    await decide(
      { params: { id: 1 }, user: { id: 99, role: 'ADMINISTRATOR' }, body: { action: 'APPROVE' } },
      res
    )

    assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body))
    assert.strictEqual(customerRow.credit_line, 500000)
    assert.strictEqual(customerRow.debt_line, 0)
  })

  test('credit_line/debt_line positif -> tersimpan persis sesuai input', async (t) => {
    const customerRow = baseCustomerRow()
    pasangMocks(t, customerRow)
    const res = buatRes()

    await decide(
      {
        params: { id: 1 },
        user: { id: 99, role: 'ADMINISTRATOR' },
        body: { action: 'APPROVE', credit_line: 5000000, debt_line: 1000000 },
      },
      res
    )

    assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body))
    assert.strictEqual(customerRow.credit_line, 5000000)
    assert.strictEqual(customerRow.debt_line, 1000000)
  })

  // Mobile Task 1 menemukan ini: tulisHasilSinkron (transaksi KEDUA) me-
  // re-fetch baris customer dari DB sebelum membalasnya ke klien lewat
  // bentukResponseSinkron -- sebuah DECIMAL yang baru dibaca ulang dari
  // MySQL balik sebagai STRING, bukan number. baseCustomerRow() di atas
  // TIDAK membuktikan ini (findByPk selalu balas objek JS yang SAMA, yang
  // sudah dimutasi jadi number oleh .update() transaksi pertama) -- di
  // sini di-mock supaya re-fetch kedua genuinely mengembalikan objek baru
  // dengan credit_line/debt_line bertipe string, meniru baris DECIMAL asli.
  test('respons decide (data.credit_line/debt_line) tetap number walau re-fetch kedua balas string DECIMAL', async (t) => {
    const customerRow = baseCustomerRow()

    let findByPkCall = 0
    t.mock.method(db, 'transaction', async (fn) => fn(fakeT()))
    t.mock.method(Customer, 'findByPk', async () => {
      findByPkCall += 1
      if (findByPkCall === 1) return customerRow
      // Re-fetch kedua (di dalam tulisHasilSinkron) -- objek BARU, meniru
      // baris segar dari DB: credit_line/debt_line string DECIMAL mentah.
      const rowKedua = {
        ...customerRow,
        credit_line: '5000000.00',
        debt_line: '1000000.00',
      }
      rowKedua.update = async (patch) => { Object.assign(rowKedua, patch) }
      return rowKedua
    })
    t.mock.method(Channel, 'findByPk', async () => ({ code: 'GT', sap_group_code: 102 }))
    t.mock.method(Area, 'findByPk', async () => ({ code: 'JKT' }))
    t.mock.method(CustomerGroup, 'findByPk', async () => ({ code: 'REG' }))
    t.mock.method(User, 'findByPk', async () => ({ sap_slpcode: 'S001' }))
    t.mock.method(PaymentTerms, 'findByPk', async () => ({ group_num: 1 }))
    t.mock.method(NooSyncLog, 'findAll', async () => [])
    t.mock.method(NooSyncLog, 'create', async (data) => data)
    t.mock.method(db, 'query', async () => [{ maxSuffix: 0 }])
    t.mock.method(Customer, 'update', async () => [1])
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (opts.method === 'GET') {
        return new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404 })
      }
      throw new Error('ECONNREFUSED')
    })

    const res = buatRes()

    await decide(
      {
        params: { id: 1 },
        user: { id: 99, role: 'ADMINISTRATOR' },
        body: { action: 'APPROVE', credit_line: 5000000, debt_line: 1000000 },
      },
      res
    )

    assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body))
    assert.strictEqual(res.body.data.credit_line, 5000000)
    assert.strictEqual(typeof res.body.data.credit_line, 'number')
    assert.strictEqual(res.body.data.debt_line, 1000000)
    assert.strictEqual(typeof res.body.data.debt_line, 'number')
  })

})

// Ground truth gateway SAP sungguhan (2026-12-29): POST create menolak
// TOTAL shipTo/billTo -- satu-satunya jalur alamat (street) adalah PATCH
// `addresses`, dipanggil SEKALI di prosesSinkronDanRespon (titik bersama
// decide APPROVE dan retrySync) SETELAH jalankanSinkronKeSap balik
// SYNCED, bukan di dalam jalankanSinkronKeSap sendiri -- lihat komentar
// aturAlamatBisnisPartner.
describe('prosesSinkronDanRespon -- PATCH alamat (addresses) setelah SYNCED (unit, full-mock, no real DB/gateway)', () => {

  const fakeT = () => ({
    LOCK: { UPDATE: 'UPDATE' },
    finished: false,
    sequelize: { query: async () => {} },
  })

  const baseCustomerRow = (patch = {}) => {
    const row = {
      id: 1,
      name: 'TOKO A',
      address: 'JL A',
      phone: '0812',
      card_code: 'ABCJKT001',
      channel_id: 1,
      area_id: 1,
      customer_group_id: 1,
      payment_term_id: 1,
      noo_submitted_by: 7,
      noo_sync_attempts: 0,
      sap_sync_status: 'PENDING_APPROVAL',
      credit_line: 0,
      debt_line: 0,
      ...patch,
    }
    row.update = async (p) => { Object.assign(row, p) }
    return row
  }

  const pasangMocksDasar = (t, customerRow, fetchHandler) => {
    t.mock.method(db, 'transaction', async (fn) => fn(fakeT()))
    t.mock.method(Customer, 'findByPk', async () => customerRow)
    t.mock.method(Channel, 'findByPk', async () => ({ code: 'GT', sap_group_code: 102 }))
    t.mock.method(Area, 'findByPk', async () => ({ code: 'JKT' }))
    t.mock.method(CustomerGroup, 'findByPk', async () => ({ code: 'REG' }))
    t.mock.method(User, 'findByPk', async () => ({ sap_slpcode: 'S001' }))
    t.mock.method(PaymentTerms, 'findByPk', async () => ({ group_num: 1 }))
    t.mock.method(NooSyncLog, 'findAll', async () => [])
    t.mock.method(NooSyncLog, 'create', async (data) => data)
    t.mock.method(db, 'query', async () => [{ maxSuffix: 0 }])
    t.mock.method(Customer, 'update', async () => [1])
    t.mock.method(globalThis, 'fetch', fetchHandler)
  }

  test('BP baru berhasil dibuat (SYNCED) -> PATCH addresses dipanggil dengan cardCode+street yang benar', async (t) => {
    const customerRow = baseCustomerRow()
    let patchBody = null
    let patchCalled = false

    pasangMocksDasar(t, customerRow, async (url, opts) => {
      if (opts.method === 'PATCH') {
        patchCalled = true
        patchBody = JSON.parse(opts.body)
        return new Response('{}', { status: 200 })
      }
      return new Response(JSON.stringify({ cardCode: 'ABCJKT001', name: 'TOKO A', groupCode: 102 }), { status: 201 })
    })

    const res = buatRes()
    await decide(
      { params: { id: 1 }, user: { id: 99, role: 'ADMINISTRATOR' }, body: { action: 'APPROVE' } },
      res
    )

    assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body))
    assert.strictEqual(res.body.sapSync.status, 'SYNCED')
    assert.strictEqual(patchCalled, true, 'PATCH addresses harus dipanggil setelah SYNCED')
    assert.deepStrictEqual(patchBody, {
      addresses: [
        { type: 'shipTo', name: 'ABCJKT001', street: 'JL A' },
        { type: 'billTo', name: 'ABCJKT001', street: 'JL A' },
      ],
    })
  })

  test('PATCH addresses gagal "already exists" (ODBC -2035) -> tetap SYNCED, tidak dianggap gagal', async (t) => {
    const customerRow = baseCustomerRow()

    pasangMocksDasar(t, customerRow, async (url, opts) => {
      if (opts.method === 'PATCH') {
        return new Response(JSON.stringify({
          code: 'SAP_BUSINESS_ERROR',
          message: 'This entry already exists in the following tables (ODBC -2035)',
        }), { status: 422 })
      }
      return new Response(JSON.stringify({ cardCode: 'ABCJKT001', name: 'TOKO A', groupCode: 102 }), { status: 201 })
    })

    const res = buatRes()
    await decide(
      { params: { id: 1 }, user: { id: 99, role: 'ADMINISTRATOR' }, body: { action: 'APPROVE' } },
      res
    )

    assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body))
    assert.strictEqual(res.body.sapSync.status, 'SYNCED', '"already exists" di PATCH alamat TIDAK BOLEH menggagalkan sinkron BP utama')
  })

  test('PATCH addresses gagal karena alasan lain (bukan "already exists") -> tetap SYNCED (alamat cuma pelengkap, tidak menggagalkan BP utama)', async (t) => {
    const customerRow = baseCustomerRow()

    pasangMocksDasar(t, customerRow, async (url, opts) => {
      if (opts.method === 'PATCH') {
        return new Response(JSON.stringify({ code: 'VALIDATION', message: '"body.addresses[0].street" wajib diisi' }), { status: 400 })
      }
      return new Response(JSON.stringify({ cardCode: 'ABCJKT001', name: 'TOKO A', groupCode: 102 }), { status: 201 })
    })

    const res = buatRes()
    await decide(
      { params: { id: 1 }, user: { id: 99, role: 'ADMINISTRATOR' }, body: { action: 'APPROVE' } },
      res
    )

    assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body))
    assert.strictEqual(res.body.sapSync.status, 'SYNCED')
  })

  test('customer.address kosong (null) -> PATCH addresses TIDAK dipanggil sama sekali', async (t) => {
    const customerRow = baseCustomerRow({ address: null })
    let patchCalled = false

    pasangMocksDasar(t, customerRow, async (url, opts) => {
      if (opts.method === 'PATCH') { patchCalled = true; return new Response('{}', { status: 200 }) }
      return new Response(JSON.stringify({ cardCode: 'ABCJKT001', name: 'TOKO A', groupCode: 102 }), { status: 201 })
    })

    const res = buatRes()
    await decide(
      { params: { id: 1 }, user: { id: 99, role: 'ADMINISTRATOR' }, body: { action: 'APPROVE' } },
      res
    )

    assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body))
    assert.strictEqual(patchCalled, false, 'tidak ada alamat buat dikirim -- PATCH tidak boleh dipanggil')
  })

  test('gagal SYNC (SYNC_FAILED, mis. network error POST) -> PATCH addresses TIDAK dipanggil sama sekali', async (t) => {
    const customerRow = baseCustomerRow()
    let patchCalled = false

    pasangMocksDasar(t, customerRow, async (url, opts) => {
      if (opts.method === 'PATCH') { patchCalled = true; return new Response('{}', { status: 200 }) }
      if (opts.method === 'GET') return new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404 })
      throw new Error('ECONNREFUSED')
    })

    const res = buatRes()
    await decide(
      { params: { id: 1 }, user: { id: 99, role: 'ADMINISTRATOR' }, body: { action: 'APPROVE' } },
      res
    )

    assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body))
    assert.strictEqual(res.body.sapSync.status, 'SYNC_FAILED')
    assert.strictEqual(patchCalled, false, 'BP sendiri gagal dibuat -- tidak ada cardCode buat dikirimi alamat')
  })

})

describe('GET /noo & GET /noo/:id -- resolve noo_photo_url (unit, DB-free)', () => {

  const customerBaris = (patch = {}) => {
    const baris = {
      id: 1,
      noo_submitted_by: 1,
      sap_sync_status: 'PENDING_APPROVAL',
      noo_photo_url: 'gw-id-abc123',
      ...patch,
    }
    // exports.getById memanggil customer.toJSON() (pola yang sama dengan
    // customer.controller.js) supaya field tambahan (sap_sync_message) bisa
    // disisipkan lewat spread tanpa bergantung pada setter atribut model --
    // fixture plain object di sini butuh method yang sama persis.
    baris.toJSON = () => ({ ...baris })
    return baris
  }

  test('GET /noo -- noo_photo_url gateway id di-resolve jadi signed URL', async (t) => {
    const baris = [customerBaris(), customerBaris({ id: 2, noo_photo_url: null })]

    t.mock.method(Customer, 'findAll', async () => baris)
    t.mock.method(fileGateway, 'resolveLinks', async (ids) => {
      assert.deepStrictEqual(ids, ['gw-id-abc123'])
      return new Map([['gw-id-abc123', 'https://gateway.test/signed/abc123']])
    })

    const req = { user: { id: 1, role: 'MD' }, query: {} }
    const res = buatRes()

    await getAll(req, res)

    assert.strictEqual(res.body[0].noo_photo_url, 'https://gateway.test/signed/abc123')
    assert.strictEqual(res.body[1].noo_photo_url, null, 'baris tanpa foto tetap null, bukan dipaksa resolve')
  })

  test('GET /noo -- id gateway yang tidak ketemu di gateway (resolveLinks balas null) -> noo_photo_url null, bukan error', async (t) => {
    t.mock.method(Customer, 'findAll', async () => [customerBaris()])
    t.mock.method(fileGateway, 'resolveLinks', async () => new Map([['gw-id-abc123', null]]))

    const req = { user: { id: 1, role: 'MD' }, query: {} }
    const res = buatRes()

    await getAll(req, res)

    assert.strictEqual(res.body[0].noo_photo_url, null)
  })

  test('GET /noo/:id -- noo_photo_url di-resolve jadi signed URL buat pengaju sendiri', async (t) => {
    t.mock.method(Customer, 'findByPk', async () => customerBaris())
    t.mock.method(fileGateway, 'resolveLinks', async (ids) => {
      assert.deepStrictEqual(ids, ['gw-id-abc123'])
      return new Map([['gw-id-abc123', 'https://gateway.test/signed/abc123']])
    })

    const req = { user: { id: 1, role: 'MD' }, params: { id: '1' } }
    const res = buatRes()

    await getById(req, res)

    assert.strictEqual(res.body.noo_photo_url, 'https://gateway.test/signed/abc123')
  })

  // Final review #5: GET /noo & GET /noo/:id harus mengambil balik
  // nik/npwp_*/credit_line/debt_line lewat scope bernama -- endpoint LAIN
  // (customer.controller.js, visit.controller.js, dst) TIDAK memanggil
  // .scope() sama sekali, jadi defaultScope Customer yang membuang kolom
  // itu buat mereka otomatis berlaku.
  test('GET /noo memanggil Customer.scope("withNooSensitiveFields") sebelum findAll', async (t) => {
    const namaScope = []
    t.mock.method(Customer, 'scope', (nama) => { namaScope.push(nama); return Customer })
    t.mock.method(Customer, 'findAll', async () => [customerBaris()])
    t.mock.method(fileGateway, 'resolveLinks', async () => new Map())

    const req = { user: { id: 1, role: 'MD' }, query: {} }
    const res = buatRes()

    await getAll(req, res)

    assert.deepStrictEqual(namaScope, ['withNooSensitiveFields'])
  })

  test('GET /noo/:id memanggil Customer.scope("withNooSensitiveFields") sebelum findByPk', async (t) => {
    const namaScope = []
    t.mock.method(Customer, 'scope', (nama) => { namaScope.push(nama); return Customer })
    t.mock.method(Customer, 'findByPk', async () => customerBaris())
    t.mock.method(fileGateway, 'resolveLinks', async () => new Map())

    const req = { user: { id: 1, role: 'MD' }, params: { id: '1' } }
    const res = buatRes()

    await getById(req, res)

    assert.deepStrictEqual(namaScope, ['withNooSensitiveFields'])
  })

  // Mobile Task 1 menemukan ini: Sequelize DECIMAL (mysql2) balik sebagai
  // STRING dari DB, bukan number -- sama persis isu yang sudah dibenerin di
  // buildBusinessPartnerPayload (final review #3), tapi belum dibenerin di
  // respons GET /noo & GET /noo/:id yang dikonsumsi mobile.
  test('GET /noo -- credit_line/debt_line dipaksa jadi number, bukan string DECIMAL mentah', async (t) => {
    const baris = [customerBaris({ credit_line: '500000.00', debt_line: '250000.50' })]

    t.mock.method(Customer, 'findAll', async () => baris)
    t.mock.method(fileGateway, 'resolveLinks', async () => new Map())

    const req = { user: { id: 1, role: 'MD' }, query: {} }
    const res = buatRes()

    await getAll(req, res)

    assert.strictEqual(res.body[0].credit_line, 500000)
    assert.strictEqual(typeof res.body[0].credit_line, 'number')
    assert.strictEqual(res.body[0].debt_line, 250000.5)
    assert.strictEqual(typeof res.body[0].debt_line, 'number')
  })

  test('GET /noo/:id -- credit_line/debt_line dipaksa jadi number, bukan string DECIMAL mentah', async (t) => {
    t.mock.method(Customer, 'findByPk', async () => customerBaris({ credit_line: '500000.00', debt_line: '250000.50' }))
    t.mock.method(fileGateway, 'resolveLinks', async () => new Map())

    const req = { user: { id: 1, role: 'MD' }, params: { id: '1' } }
    const res = buatRes()

    await getById(req, res)

    assert.strictEqual(res.body.credit_line, 500000)
    assert.strictEqual(typeof res.body.credit_line, 'number')
    assert.strictEqual(res.body.debt_line, 250000.5)
    assert.strictEqual(typeof res.body.debt_line, 'number')
  })

  // Web NOO decide page: pesan kegagalan sinkron SAP sudah tercatat di
  // noo_sync_logs (catatSyncLog) tapi tidak pernah diekspos lewat API --
  // baris SYNC_FAILED harus menyertakan sap_sync_message dari attempt
  // TERAKHIR supaya web/mobile bisa menampilkan alasan gagalnya tanpa
  // harus mengandalkan respons transient dari decide/retry-sync.
  test('GET /noo/:id -- baris SYNC_FAILED menyertakan sap_sync_message dari NooSyncLog attempt terakhir', async (t) => {
    t.mock.method(Customer, 'findByPk', async () => customerBaris({ sap_sync_status: 'SYNC_FAILED' }))
    t.mock.method(fileGateway, 'resolveLinks', async () => new Map())
    t.mock.method(NooSyncLog, 'findOne', async (opts) => {
      assert.strictEqual(opts.where.customer_id, 1)
      return { sap_message: 'Gateway SAP timeout setelah 30 detik.' }
    })

    const req = { user: { id: 1, role: 'MD' }, params: { id: '1' } }
    const res = buatRes()

    await getById(req, res)

    assert.strictEqual(res.body.sap_sync_message, 'Gateway SAP timeout setelah 30 detik.')
  })

  test('GET /noo/:id -- baris bukan SYNC_FAILED tidak query NooSyncLog, sap_sync_message null', async (t) => {
    t.mock.method(Customer, 'findByPk', async () => customerBaris({ sap_sync_status: 'DRY_RUN' }))
    t.mock.method(fileGateway, 'resolveLinks', async () => new Map())
    t.mock.method(NooSyncLog, 'findOne', async () => {
      assert.fail('tidak boleh query NooSyncLog untuk status selain SYNC_FAILED')
    })

    const req = { user: { id: 1, role: 'MD' }, params: { id: '1' } }
    const res = buatRes()

    await getById(req, res)

    assert.strictEqual(res.body.sap_sync_message, null)
  })

  test('GET /noo/:id -- SYNC_FAILED tapi tidak ada log sama sekali, sap_sync_message null (bukan error)', async (t) => {
    t.mock.method(Customer, 'findByPk', async () => customerBaris({ sap_sync_status: 'SYNC_FAILED' }))
    t.mock.method(fileGateway, 'resolveLinks', async () => new Map())
    t.mock.method(NooSyncLog, 'findOne', async () => null)

    const req = { user: { id: 1, role: 'MD' }, params: { id: '1' } }
    const res = buatRes()

    await getById(req, res)

    assert.strictEqual(res.body.sap_sync_message, null)
  })

})

describe('syncingSudahBasi', () => {
  const umur = (ms, status = 'SYNCING') => ({
    sap_sync_status: status,
    noo_sync_started_at: new Date(Date.now() - ms),
  })

  test('hanya SYNCING yang lebih tua dari batas', () => {
    assert.strictEqual(syncingSudahBasi(umur(BATAS_SYNCING_BASI_MS + 1000)), true)
    assert.strictEqual(syncingSudahBasi(umur(BATAS_SYNCING_BASI_MS - 5000)), false)
    assert.strictEqual(syncingSudahBasi(umur(BATAS_SYNCING_BASI_MS * 9, 'SYNCED')), false)
  })

  test('tanpa waktu mulai -> umurnya tidak diketahui, dianggap masih berjalan', () => {
    assert.strictEqual(syncingSudahBasi({ sap_sync_status: 'SYNCING', noo_sync_started_at: null }), false)
  })

  test('batasnya jauh di atas durasi terpanjang satu request (3 POST + 2 GET x 15 detik)', () => {
    assert.ok(BATAS_SYNCING_BASI_MS > 5 * 15000 * 2)
  })
})
