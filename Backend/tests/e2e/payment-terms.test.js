require('dotenv').config({ quiet: true })

const { test, describe, before, after } = require('node:test')
const assert = require('node:assert')
const jwt = require('jsonwebtoken')

const BASE = process.env.TEST_BASE_URL || 'http://localhost:1000'
const USER_ID = Number(process.env.TEST_USER_ID || 1)
const ADMIN_ID = Number(process.env.TEST_ADMIN_ID || 2)

// Role sungguhan diambil dari DB oleh auth middleware, bukan dari JWT,
// jadi yang menentukan lolos/tidaknya gerbang adalah id-nya.
const authHeader = (id = USER_ID) => ({
    Authorization: 'Bearer ' + jwt.sign(
        { id, role: 'MD' },
        process.env.JWT_SECRET,
        { expiresIn: '10m' }
    ),
})

const get = async (path, id = ADMIN_ID) => {
    const res = await fetch(BASE + path, { headers: authHeader(id) })
    const text = await res.text()
    let body
    try { body = JSON.parse(text) } catch { body = text }
    return { status: res.status, body }
}

const kirim = async (method, path, id, body) => {
    const res = await fetch(BASE + path, {
        method,
        headers: { ...authHeader(id), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    })
    const text = await res.text()
    let parsed
    try { parsed = JSON.parse(text) } catch { parsed = text }
    return { status: res.status, body: parsed }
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

describe('Payment Terms CRUD', () => {

    // Tesnya MEMBUAT payment term sendiri, tidak menyentuh baris yang
    // sudah ada -- sama pola dengan customer-update.test.js.
    const dibuat = []

    after(async () => {
        if (dibuat.length === 0) return

        const mysql = require('mysql2/promise')
        const c = await mysql.createConnection({
            host: process.env.DB_HOST,
            user: process.env.DB_USER,
            password: process.env.DB_PASS,
            database: process.env.DB_NAME,
        })
        await c.query('DELETE FROM customers WHERE name = ?', ['TES PT DUMMY -- JANGAN DIPAKAI'])
        await c.query('DELETE FROM payment_terms WHERE id IN (?)', [dibuat])
        await c.end()

        console.log(`  (bersih-bersih: ${dibuat.length} payment term tes dihapus)`)
    })

    test('POST /api/payment-terms sebagai ADMINISTRATOR -> 200, tersimpan', async () => {
        const res = await kirim('POST', '/api/payment-terms', ADMIN_ID, {
            code: 'TESPT1',
            name: 'Tes Payment Term 1',
        })

        assert.strictEqual(res.status, 200, JSON.stringify(res.body))
        assert.strictEqual(res.body.code, 'TESPT1')
        assert.strictEqual(res.body.name, 'Tes Payment Term 1')
        assert.strictEqual(res.body.status, 'ACTIVE')

        dibuat.push(res.body.id)
    })

    test('POST tanpa code -> 400', async () => {
        const res = await kirim('POST', '/api/payment-terms', ADMIN_ID, { name: 'Tanpa Code' })
        assert.strictEqual(res.status, 400)
    })

    test('POST tanpa name -> 400', async () => {
        const res = await kirim('POST', '/api/payment-terms', ADMIN_ID, { code: 'TESPTX' })
        assert.strictEqual(res.status, 400)
    })

    test('POST sebagai non-admin -> 403', async () => {
        const res = await kirim('POST', '/api/payment-terms', USER_ID, {
            code: 'TESPT2',
            name: 'Tes Payment Term 2',
        })
        assert.strictEqual(res.status, 403)
    })

    test('GET /api/payment-terms -> memuat payment term yang baru dibuat', async () => {
        const res = await get('/api/payment-terms')
        assert.strictEqual(res.status, 200)
        assert.ok(res.body.some((p) => p.id === dibuat[0]), 'payment term baru tidak muncul di GET')
    })

    test('PUT group_num -> tersimpan, round-trip lewat GET', async () => {
        const nilai = 112233

        const put = await kirim('PUT', `/api/payment-terms/${dibuat[0]}`, ADMIN_ID, {
            group_num: nilai,
        })

        assert.strictEqual(put.status, 200, JSON.stringify(put.body))
        assert.strictEqual(put.body.group_num, nilai)

        const get1 = await get('/api/payment-terms')
        const baca = get1.body.find((p) => p.id === dibuat[0])
        assert.ok(baca, 'payment term tidak ditemukan di GET /api/payment-terms')
        assert.strictEqual(baca.group_num, nilai)
    })

    // group_num TIDAK punya daftar resmi (beda dari sap_group_code channel)
    // -- angka berapa pun diterima, tidak ada 400 untuk nilai "di luar daftar".
    test('group_num null / string kosong -> dikosongkan; "77" -> diterima sebagai angka; angka besar tetap diterima', async () => {
        for (const [kirimNilai, harapan] of [['77', 77], ['', null], [999999, 999999], [null, null]]) {
            const res = await kirim('PUT', `/api/payment-terms/${dibuat[0]}`, ADMIN_ID, { group_num: kirimNilai })
            assert.strictEqual(res.status, 200, JSON.stringify(res.body))
            assert.strictEqual(res.body.group_num, harapan)
        }
    })

    test('group_num bukan angka -> 400', async () => {
        const res = await kirim('PUT', `/api/payment-terms/${dibuat[0]}`, ADMIN_ID, { group_num: 'abc' })
        assert.strictEqual(res.status, 400)
    })

    test('PUT sebagai non-admin -> 403', async () => {
        const res = await kirim('PUT', `/api/payment-terms/${dibuat[0]}`, USER_ID, { group_num: 1 })
        assert.strictEqual(res.status, 403)
    })

    test('DELETE saat masih dipakai customer -> 400, tidak terhapus', async () => {
        const opts = (await get('/api/customers/form-options')).body
        const group = opts.customerGroups.find((g) => g.code)
        assert.ok(group, 'tidak ada customer group yang punya code')
        assert.ok(opts.areas.length > 0, 'tidak ada area')
        assert.ok(opts.channels.length > 0, 'tidak ada channel')

        const customer = await kirim('POST', '/api/customers', ADMIN_ID, {
            name: 'TES PT DUMMY -- JANGAN DIPAKAI',
            customer_group_id: group.id,
            area_id: opts.areas[0].id,
            channel_id: opts.channels[0].id,
            latitude: '-6.200000',
            longitude: '106.816666',
            location_accuracy: 5,
            address: 'ALAMAT TES',
            owner_name: 'PEMILIK TES',
            phone: '0822222222',
        })
        assert.strictEqual(customer.status, 201, JSON.stringify(customer.body))

        // payment_term_id belum diekspos lewat endpoint customer (di luar
        // lingkup task ini) -- diset langsung lewat SQL supaya delete-guard
        // bisa diuji.
        const mysql = require('mysql2/promise')
        const c = await mysql.createConnection({
            host: process.env.DB_HOST,
            user: process.env.DB_USER,
            password: process.env.DB_PASS,
            database: process.env.DB_NAME,
        })

        try {

            await c.query('UPDATE customers SET payment_term_id = ? WHERE id = ?', [dibuat[0], customer.body.id])

            const del = await kirim('DELETE', `/api/payment-terms/${dibuat[0]}`, ADMIN_ID)
            assert.strictEqual(del.status, 400, JSON.stringify(del.body))

            const get1 = await get('/api/payment-terms')
            assert.ok(get1.body.some((p) => p.id === dibuat[0]), 'payment term seharusnya belum terhapus')

        } finally {
            await c.query('DELETE FROM customers WHERE id = ?', [customer.body.id])
            await c.end()
        }
    })

    test('DELETE saat tidak dipakai -> 200, hilang dari GET', async () => {
        const del = await kirim('DELETE', `/api/payment-terms/${dibuat[0]}`, ADMIN_ID)
        assert.strictEqual(del.status, 200, JSON.stringify(del.body))

        const get1 = await get('/api/payment-terms')
        assert.ok(!get1.body.some((p) => p.id === dibuat[0]), 'payment term seharusnya sudah terhapus')

        dibuat.length = 0
    })

})
