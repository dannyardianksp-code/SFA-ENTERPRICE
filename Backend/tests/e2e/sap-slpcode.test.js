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

describe('SAP SlpCode CRUD', () => {

    // Tesnya MEMBUAT baris sendiri, tidak menyentuh 54 baris referensi
    // yang sudah ada -- sama pola dengan payment-terms.test.js.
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
        await c.query('DELETE FROM sap_slpcodes WHERE id IN (?)', [dibuat])
        await c.end()

        console.log(`  (bersih-bersih: ${dibuat.length} SAP SlpCode tes dihapus)`)
    })

    test('GET /api/sap-slpcodes -> memuat 54 baris referensi (data awal)', async () => {
        const res = await get('/api/sap-slpcodes')
        assert.strictEqual(res.status, 200)
        assert.ok(res.body.some((s) => s.code === '21' && s.name === 'HASAN'))
    })

    test('POST sebagai ADMINISTRATOR -> 200, tersimpan', async () => {
        const res = await kirim('POST', '/api/sap-slpcodes', ADMIN_ID, {
            code: 'TES99',
            name: 'Tes SlpCode',
            branch: 'JAKARTA',
        })

        assert.strictEqual(res.status, 200, JSON.stringify(res.body))
        assert.strictEqual(res.body.code, 'TES99')
        assert.strictEqual(res.body.name, 'Tes SlpCode')
        assert.strictEqual(res.body.branch, 'JAKARTA')

        dibuat.push(res.body.id)
    })

    test('POST tanpa code -> 400', async () => {
        const res = await kirim('POST', '/api/sap-slpcodes', ADMIN_ID, { name: 'Tanpa Code' })
        assert.strictEqual(res.status, 400)
    })

    test('POST tanpa name -> 400', async () => {
        const res = await kirim('POST', '/api/sap-slpcodes', ADMIN_ID, { code: 'TESX' })
        assert.strictEqual(res.status, 400)
    })

    test('POST sebagai non-admin -> 403', async () => {
        const res = await kirim('POST', '/api/sap-slpcodes', USER_ID, {
            code: 'TES98',
            name: 'Tes SlpCode 2',
        })
        assert.strictEqual(res.status, 403)
    })

    test('PUT branch -> tersimpan, round-trip lewat GET', async () => {
        const put = await kirim('PUT', `/api/sap-slpcodes/${dibuat[0]}`, ADMIN_ID, {
            branch: 'BANDUNG',
        })

        assert.strictEqual(put.status, 200, JSON.stringify(put.body))
        assert.strictEqual(put.body.branch, 'BANDUNG')

        const get1 = await get('/api/sap-slpcodes')
        const baca = get1.body.find((s) => s.id === dibuat[0])
        assert.ok(baca, 'SAP SlpCode tidak ditemukan di GET /api/sap-slpcodes')
        assert.strictEqual(baca.branch, 'BANDUNG')
    })

    test('PUT branch kosong -> dikosongkan (null)', async () => {
        const res = await kirim('PUT', `/api/sap-slpcodes/${dibuat[0]}`, ADMIN_ID, { branch: '' })
        assert.strictEqual(res.status, 200, JSON.stringify(res.body))
        assert.strictEqual(res.body.branch, null)
    })

    test('PUT name kosong -> 400', async () => {
        const res = await kirim('PUT', `/api/sap-slpcodes/${dibuat[0]}`, ADMIN_ID, { name: '' })
        assert.strictEqual(res.status, 400)
    })

    test('PUT sebagai non-admin -> 403', async () => {
        const res = await kirim('PUT', `/api/sap-slpcodes/${dibuat[0]}`, USER_ID, { branch: 'JAKARTA' })
        assert.strictEqual(res.status, 403)
    })

    test('DELETE saat masih dipakai user -> 400, tidak terhapus', async () => {
        const mysql = require('mysql2/promise')
        const c = await mysql.createConnection({
            host: process.env.DB_HOST,
            user: process.env.DB_USER,
            password: process.env.DB_PASS,
            database: process.env.DB_NAME,
        })

        try {
            const [[slp]] = await c.query('SELECT code FROM sap_slpcodes WHERE id = ?', [dibuat[0]])
            await c.query('UPDATE users SET sap_slpcode = ? WHERE id = ?', [slp.code, USER_ID])

            const del = await kirim('DELETE', `/api/sap-slpcodes/${dibuat[0]}`, ADMIN_ID)
            assert.strictEqual(del.status, 400, JSON.stringify(del.body))

            const get1 = await get('/api/sap-slpcodes')
            assert.ok(get1.body.some((s) => s.id === dibuat[0]), 'SAP SlpCode seharusnya belum terhapus')

        } finally {
            await c.query('UPDATE users SET sap_slpcode = NULL WHERE id = ?', [USER_ID])
            await c.end()
        }
    })

    test('DELETE saat tidak dipakai -> 200, hilang dari GET', async () => {
        const del = await kirim('DELETE', `/api/sap-slpcodes/${dibuat[0]}`, ADMIN_ID)
        assert.strictEqual(del.status, 200, JSON.stringify(del.body))

        const get1 = await get('/api/sap-slpcodes')
        assert.ok(!get1.body.some((s) => s.id === dibuat[0]), 'SAP SlpCode seharusnya sudah terhapus')

        dibuat.length = 0
    })

})
