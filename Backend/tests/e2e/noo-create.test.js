require('dotenv').config({ quiet: true })

const { test, describe, before, after } = require('node:test')
const assert = require('node:assert')
const jwt = require('jsonwebtoken')

const BASE = process.env.TEST_BASE_URL || 'http://localhost:1000'
const USER_ID = Number(process.env.TEST_USER_ID || 1)

// auth.middleware.js memuat ulang user dari database per request dan
// MENGABAIKAN field `role` di payload token (lihat komentar di
// src/middleware/auth.middleware.js) -- jadi role efektif ditentukan oleh
// baris user di database, bukan oleh token. Untuk menguji role NON
// FIELD_ROLES perlu user lain yang sungguh berstatus itu di database,
// bukan sekadar token dengan klaim role berbeda.
const SUPERVISOR_USER_ID = Number(process.env.TEST_SUPERVISOR_USER_ID || 3)

// Hanya dipakai di sini untuk membuat/menghapus fixture payment_terms
// lewat POST/DELETE /api/payment-terms (ADMINISTRATOR), sama pola dengan
// ADMIN_ID di tests/e2e/payment-terms.test.js.
const ADMIN_USER_ID = Number(process.env.TEST_ADMIN_ID || 2)

const authHeader = (userId = USER_ID) => ({
    Authorization: 'Bearer ' + jwt.sign(
        { id: userId },
        process.env.JWT_SECRET,
        { expiresIn: '10m' }
    ),
})

const get = async (path, withAuth = true, userId = USER_ID) => {
    const res = await fetch(BASE + path, {
        headers: withAuth ? authHeader(userId) : {},
    })
    const text = await res.text()
    let body
    try { body = JSON.parse(text) } catch { body = text }
    return { status: res.status, body }
}

/** Koneksi mysql2 untuk penyiapan dan pembersihan langsung. */
const db = async () => {
    const mysql = require('mysql2/promise')
    return mysql.createConnection({
        host: process.env.DB_HOST,
        user: process.env.DB_USER,
        password: process.env.DB_PASS,
        database: process.env.DB_NAME,
    })
}

const post = async (path, payload, { userId = USER_ID, withAuth = true } = {}) => {
    const res = await fetch(BASE + path, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(withAuth ? authHeader(userId) : {}),
        },
        body: JSON.stringify(payload),
    })
    const text = await res.text()
    let body
    try { body = JSON.parse(text) } catch { body = text }
    return { status: res.status, body }
}

before(async () => {
    try {
        const res = await fetch(BASE + '/')
        assert.strictEqual(res.status, 200)
    } catch {
        throw new Error(
            `Server tidak bisa dihubungi di ${BASE}.\n` +
            `Jalankan "npm run dev" lebih dulu.`
        )
    }
})

describe('POST /api/noo', () => {

    const dibuat = []
    let opts
    let paymentTermId

    const payloadValid = (patch = {}) => ({
        name: 'NOO CLAUDE ' + Date.now() + Math.random().toString(36).slice(2, 7),
        customer_group_id: opts.customerGroups[0].id,
        area_id: opts.areas[0].id,
        channel_id: opts.channels[0].id,
        latitude: '-6.125722840252188',
        longitude: '106.78554763944275',
        location_accuracy: 12,
        // Field NOO expansion (brief Task 3) -- semua wajib sejak
        // validateNooExpansionFields. pkp_status NON_PKP dipilih sebagai
        // default fixture supaya cukup mengisi nik, tidak perlu ketiga
        // field npwp sekaligus.
        branch: 'JAKARTA',
        sub_group: 'RITEL',
        payment_term_id: paymentTermId,
        kelurahan: 'Kelurahan Tes',
        kecamatan: 'Kecamatan Tes',
        kabupaten: 'Kabupaten Tes',
        pkp_status: 'NON_PKP',
        nik: '1234567890123456',
        ...patch,
    })

    before(async () => {
        const res = await get('/api/customers/form-options')
        opts = res.body

        assert.ok(opts.areas.length > 0, 'tidak ada area — tes tidak bisa jalan')
        assert.ok(opts.channels.length > 0, 'tidak ada channel')
        assert.ok(opts.customerGroups.length > 0, 'tidak ada customer group')

        // payment_term_id sekarang wajib di POST /api/noo (brief Task 3) --
        // dibuat sendiri lewat POST /api/payment-terms (ADMINISTRATOR),
        // sama pola dengan tests/e2e/payment-terms.test.js, bukan
        // menyentuh baris payment_terms yang sudah ada.
        const pt = await post('/api/payment-terms', {
            code: 'TESPTNOO' + Date.now().toString(36),
            name: 'Tes Payment Term NOO Create',
        }, { userId: ADMIN_USER_ID })

        assert.strictEqual(pt.status, 200, JSON.stringify(pt.body))
        paymentTermId = pt.body.id
    })

    // Tidak ada endpoint DELETE customer -- penghapusan dilakukan
    // langsung lewat mysql2, sama pola dengan tests/e2e/customer-create.test.js.
    after(async () => {
        const mysql = require('mysql2/promise')
        const c = await mysql.createConnection({
            host: process.env.DB_HOST,
            user: process.env.DB_USER,
            password: process.env.DB_PASS,
            database: process.env.DB_NAME,
        })

        if (dibuat.length > 0) {
            await c.query('DELETE FROM customers WHERE id IN (?)', [dibuat])
            console.log(`  (bersih-bersih: ${dibuat.length} NOO tes dihapus)`)
        }

        // Dihapus SETELAH customers -- customers.payment_term_id punya FK
        // constraint ke payment_terms(id) (lihat migrations/039 dan
        // delete-guard di src/routes/paymentTerms.routes.js), jadi baris
        // ini tidak boleh dihapus duluan selagi masih dirujuk baris NOO
        // fixture di atas.
        if (paymentTermId) {
            await c.query('DELETE FROM payment_terms WHERE id = ?', [paymentTermId])
        }

        await c.end()
    })

    test('role FIELD_ROLES (MD) submit NOO -> 201, PENDING_APPROVAL, card_code kebentuk', async () => {
        const res = await post('/api/noo', payloadValid(), { userId: USER_ID })
        if (res.body?.id) dibuat.push(res.body.id)

        assert.strictEqual(res.status, 201, JSON.stringify(res.body))
        assert.ok(res.body.id, 'tidak ada id')
        assert.strictEqual(res.body.sap_sync_status, 'PENDING_APPROVAL')
        assert.match(
            res.body.card_code,
            /^[A-Z0-9]+\d{3}$/,
            `card_code tidak sesuai pola: ${res.body.card_code}`
        )
    })

    test('role bukan FIELD_ROLES (SUPERVISOR) -> 403', async () => {
        const res = await post('/api/noo', payloadValid(), { userId: SUPERVISOR_USER_ID })
        if (res.body?.id) dibuat.push(res.body.id)

        assert.strictEqual(res.status, 403, JSON.stringify(res.body))
    })

    // assertAreaChannelAccess (sama invarian dengan POST /api/customers) --
    // MD dibatasi ke channel yang di-assign ke dirinya sendiri. NOO tetap
    // jalur pembuatan customer, jadi pelanggaran ini harus ditolak 403
    // di sini juga, bukan lolos membuat customer di channel orang lain.
    test('channel di luar jangkauan sales ditolak 403', async () => {
        const mysql = require('mysql2/promise')
        const conn = await mysql.createConnection({
            host: process.env.DB_HOST,
            user: process.env.DB_USER,
            password: process.env.DB_PASS,
            database: process.env.DB_NAME,
        })
        const [rows] = await conn.query(
            'SELECT id FROM channels WHERE id != ? LIMIT 1',
            [opts.channels[0].id]
        )
        await conn.end()

        if (rows.length === 0) return

        const res = await post('/api/noo', payloadValid({
            channel_id: rows[0].id,
        }), { userId: USER_ID })
        if (res.body?.id) dibuat.push(res.body.id)

        assert.strictEqual(res.status, 403, JSON.stringify(res.body))
        assert.match(res.body.message, /[Cc]hannel/)
    })

    test('2 NOO nama toko identik + area sama -> card_code kedua beda (bump urutan)', async () => {
        const payload = payloadValid()

        const res1 = await post('/api/noo', payload, { userId: USER_ID })
        if (res1.body?.id) dibuat.push(res1.body.id)
        const res2 = await post('/api/noo', payload, { userId: USER_ID })
        if (res2.body?.id) dibuat.push(res2.body.id)

        assert.strictEqual(res1.status, 201, JSON.stringify(res1.body))
        assert.strictEqual(res2.status, 201, JSON.stringify(res2.body))

        assert.notStrictEqual(
            res1.body.card_code,
            res2.body.card_code,
            'card_code tidak berbeda — bump urutan gagal'
        )

        const prefix = (cc) => cc.slice(0, -3)
        const suffix = (cc) => Number(cc.slice(-3))

        assert.strictEqual(
            prefix(res1.body.card_code),
            prefix(res2.body.card_code),
            'prefix huruf+area seharusnya sama'
        )

        assert.notStrictEqual(
            suffix(res1.body.card_code),
            suffix(res2.body.card_code),
            'urutan 3 digit seharusnya beda'
        )
    })

    // Dulu pencarian urutan selalu mulai dari 001 dan menyerah setelah 3
    // percobaan, jadi outlet ke-4 dengan prefix+area sama selalu 500.
    test('prefix+area yang sudah punya 001-003 (termasuk yang REJECTED) -> NOO berikutnya 004, lalu 005', async () => {
        const prefix = await (async () => {
            const c = await db()
            try {
                const [[baris]] = await c.query('SELECT code FROM areas WHERE id = ?', [opts.areas[0].id])
                const awalan = 'ZQX' + baris.code.toUpperCase()

                const [[ada]] = await c.query('SELECT COUNT(*) AS n FROM customers WHERE card_code LIKE ?', [awalan + '%'])
                assert.strictEqual(Number(ada.n), 0, 'prefix fixture sudah terpakai -- tes ini tidak membuktikan apa pun')

                for (const [suffix, status] of [['001', 'SYNCED'], ['002', 'REJECTED'], ['003', 'PENDING_APPROVAL']]) {
                    const [hasil] = await c.query(
                        'INSERT INTO customers (name, card_code, sap_sync_status, noo_submitted_by) VALUES (?, ?, ?, ?)',
                        ['ZQX CLAUDE FIXTURE ' + suffix, awalan + suffix, status, USER_ID]
                    )
                    dibuat.push(hasil.insertId)
                }

                return awalan
            } finally {
                await c.end()
            }
        })()

        for (const suffix of ['004', '005']) {
            const res = await post('/api/noo', payloadValid({ name: 'TOKO ZQX CLAUDE' }), { userId: USER_ID })
            if (res.body?.id) dibuat.push(res.body.id)

            assert.strictEqual(res.status, 201, JSON.stringify(res.body))
            assert.strictEqual(res.body.card_code, prefix + suffix)
        }
    })

})

// Id user tetap (dev database tidak dihapus/dibuat ulang antar sesi, sama
// konvensi dengan tests/e2e/hierarchy-access.test.js). Topologi NYATA
// diverifikasi langsung ke database sebelum berkas ini ditulis -- JAKARTA
// (3) membawahi TINO (37) dan SUBUR (38); TRIA (32) ada di bawah BANDUNG
// (31), supervisor yang BERBEDA, jadi di luar subtree JAKARTA. Dipakai
// HANYA sebagai pemilik baris NOO fixture (noo_submitted_by) dan pemanggil
// GET -- tidak ada satu pun field milik baris users yang ditulis di sini.
const JAKARTA = 3
const TINO = 37
const TRIA = 32
const ADMIN = 2

describe('GET /api/noo', () => {

    const dibuat = []

    let idMilikTino = null
    let idMilikTria = null
    let idMilikSaya = null

    before(async () => {
        const c = await db()

        const [hasilTino] = await c.query(
            `INSERT INTO customers (name, sap_sync_status, noo_submitted_by, noo_submitted_at)
             VALUES (?, 'PENDING_APPROVAL', ?, NOW())`,
            ['NOO CLAUDE GETALL TINO ' + Date.now(), TINO]
        )
        idMilikTino = hasilTino.insertId
        dibuat.push(idMilikTino)

        const [hasilTria] = await c.query(
            `INSERT INTO customers (name, sap_sync_status, noo_submitted_by, noo_submitted_at)
             VALUES (?, 'PENDING_APPROVAL', ?, NOW())`,
            ['NOO CLAUDE GETALL TRIA ' + Date.now(), TRIA]
        )
        idMilikTria = hasilTria.insertId
        dibuat.push(idMilikTria)

        // USER_ID (1) adalah FIELD_ROLES (MD) -- lihat komentar di atas
        // file. Dipakai untuk membuktikan FIELD_ROLES cuma boleh melihat
        // NOO miliknya sendiri, bukan subtree siapa pun.
        const [hasilSaya] = await c.query(
            `INSERT INTO customers (name, sap_sync_status, noo_submitted_by, noo_submitted_at)
             VALUES (?, 'PENDING_APPROVAL', ?, NOW())`,
            ['NOO CLAUDE GETALL MILIK SENDIRI ' + Date.now(), USER_ID]
        )
        idMilikSaya = hasilSaya.insertId
        dibuat.push(idMilikSaya)

        await c.end()
    })

    after(async () => {
        if (dibuat.length === 0) return

        const c = await db()
        await c.query('DELETE FROM customers WHERE id IN (?)', [dibuat])
        await c.end()

        console.log(`  (bersih-bersih: ${dibuat.length} NOO fixture GET /api/noo dihapus)`)
    })

    test('Supervisor cuma lihat NOO anak buahnya', async () => {
        const res = await get('/api/noo', true, JAKARTA)

        assert.strictEqual(res.status, 200, JSON.stringify(res.body))

        const ids = res.body.map(c => c.id)

        assert.ok(
            ids.includes(idMilikTino),
            'NOO milik TINO (anak buah JAKARTA) seharusnya terlihat'
        )
        assert.ok(
            !ids.includes(idMilikTria),
            'NOO milik TRIA (anak buah BANDUNG, bukan JAKARTA) seharusnya TIDAK terlihat'
        )
    })

    test('Administrator lihat semua', async () => {
        const res = await get('/api/noo', true, ADMIN)

        assert.strictEqual(res.status, 200, JSON.stringify(res.body))

        const ids = res.body.map(c => c.id)

        assert.ok(ids.includes(idMilikTino), 'administrator seharusnya melihat NOO milik TINO')
        assert.ok(ids.includes(idMilikTria), 'administrator seharusnya melihat NOO milik TRIA')
    })

    test('FIELD_ROLES (pengaju) cuma lihat NOO miliknya sendiri, bukan subtree', async () => {
        const res = await get('/api/noo', true, USER_ID)

        assert.strictEqual(res.status, 200, JSON.stringify(res.body))

        const ids = res.body.map(c => c.id)

        assert.ok(
            ids.includes(idMilikSaya),
            'FIELD_ROLES seharusnya melihat NOO miliknya sendiri'
        )
        assert.ok(
            !ids.includes(idMilikTino),
            'FIELD_ROLES TIDAK BOLEH melihat NOO milik user lain (TINO), walau sama-sama di database'
        )
        assert.ok(
            !ids.includes(idMilikTria),
            'FIELD_ROLES TIDAK BOLEH melihat NOO milik user lain (TRIA)'
        )
    })

})

describe('GET /api/noo/:id', () => {

    const dibuat = []

    test('404 kalau bukan baris NOO (sap_sync_status NOT_SYNCED)', async () => {
        const c = await db()

        // Tidak mengisi noo_submitted_by / sap_sync_status sama sekali --
        // default kolomnya 'NOT_SYNCED', persis customer biasa yang tidak
        // pernah diajukan lewat NOO.
        const [hasil] = await c.query(
            `INSERT INTO customers (name) VALUES (?)`,
            ['CUSTOMER BIASA BUKAN NOO ' + Date.now()]
        )
        await c.end()

        const idBukanNoo = hasil.insertId
        dibuat.push(idBukanNoo)

        const cekStatus = await db()
        const [[baris]] = await cekStatus.query(
            'SELECT sap_sync_status FROM customers WHERE id = ?',
            [idBukanNoo]
        )
        await cekStatus.end()

        assert.strictEqual(
            baris.sap_sync_status,
            'NOT_SYNCED',
            'fixture-nya sendiri harus NOT_SYNCED -- kalau tidak, tes ini tidak membuktikan apa pun'
        )

        const res = await get(`/api/noo/${idBukanNoo}`, true, ADMIN)

        assert.strictEqual(res.status, 404, JSON.stringify(res.body))
    })

    test('FIELD_ROLES (pengaju) lihat NOO miliknya sendiri -> 200', async () => {
        const c = await db()
        const [hasil] = await c.query(
            `INSERT INTO customers (name, sap_sync_status, noo_submitted_by, noo_submitted_at)
             VALUES (?, 'PENDING_APPROVAL', ?, NOW())`,
            ['NOO CLAUDE GETBYID MILIK SENDIRI ' + Date.now(), USER_ID]
        )
        await c.end()

        const idMilikSaya = hasil.insertId
        dibuat.push(idMilikSaya)

        const res = await get(`/api/noo/${idMilikSaya}`, true, USER_ID)

        assert.strictEqual(res.status, 200, JSON.stringify(res.body))
        assert.strictEqual(res.body.id, idMilikSaya)
    })

    test('GET /api/noo/:id menyertakan nama Area/Channel/CustomerGroup/pengaju, bukan cuma id', async () => {
        const opts = (await get('/api/customers/form-options')).body

        const c = await db()
        const [hasil] = await c.query(
            `INSERT INTO customers
                (name, sap_sync_status, noo_submitted_by, noo_submitted_at, area_id, channel_id, customer_group_id)
             VALUES (?, 'PENDING_APPROVAL', ?, NOW(), ?, ?, ?)`,
            [
                'NOO CLAUDE GETBYID ENRICHED ' + Date.now(),
                USER_ID,
                opts.areas[0].id,
                opts.channels[0].id,
                opts.customerGroups[0].id,
            ]
        )
        await c.end()

        const idEnriched = hasil.insertId
        dibuat.push(idEnriched)

        const res = await get(`/api/noo/${idEnriched}`, true, ADMIN)

        assert.strictEqual(res.status, 200, JSON.stringify(res.body))
        assert.strictEqual(res.body.Area?.id, opts.areas[0].id, 'Area tidak ter-include')
        assert.strictEqual(res.body.Channel?.id, opts.channels[0].id, 'Channel tidak ter-include')
        assert.strictEqual(res.body.CustomerGroup?.id, opts.customerGroups[0].id, 'CustomerGroup tidak ter-include')
        assert.strictEqual(res.body.NooSubmittedBy?.id, USER_ID, 'NooSubmittedBy tidak ter-include')
        assert.ok(res.body.NooSubmittedBy?.name, 'NooSubmittedBy.name kosong')
    })

    test('FIELD_ROLES (bukan pengaju) lihat NOO milik user lain -> 403', async () => {
        const c = await db()
        const [hasil] = await c.query(
            `INSERT INTO customers (name, sap_sync_status, noo_submitted_by, noo_submitted_at)
             VALUES (?, 'PENDING_APPROVAL', ?, NOW())`,
            ['NOO CLAUDE GETBYID MILIK TINO ' + Date.now(), TINO]
        )
        await c.end()

        const idMilikTino = hasil.insertId
        dibuat.push(idMilikTino)

        // USER_ID (1) FIELD_ROLES, BUKAN pengaju baris ini (TINO/37) --
        // hak lihat-punya-sendiri TIDAK BOLEH menjelma jadi hak lihat
        // NOO siapa pun.
        const res = await get(`/api/noo/${idMilikTino}`, true, USER_ID)

        assert.strictEqual(res.status, 403, JSON.stringify(res.body))
    })

    after(async () => {
        if (dibuat.length === 0) return

        const c = await db()
        await c.query('DELETE FROM customers WHERE id IN (?)', [dibuat])
        await c.end()

        console.log(`  (bersih-bersih: ${dibuat.length} customer non-NOO tes dihapus)`)
    })

})
