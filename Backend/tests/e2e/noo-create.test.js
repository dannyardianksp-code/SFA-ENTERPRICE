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

const authHeader = (userId = USER_ID) => ({
    Authorization: 'Bearer ' + jwt.sign(
        { id: userId },
        process.env.JWT_SECRET,
        { expiresIn: '10m' }
    ),
})

const get = async (path, withAuth = true) => {
    const res = await fetch(BASE + path, {
        headers: withAuth ? authHeader() : {},
    })
    const text = await res.text()
    let body
    try { body = JSON.parse(text) } catch { body = text }
    return { status: res.status, body }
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

    const payloadValid = (patch = {}) => ({
        name: 'NOO CLAUDE ' + Date.now() + Math.random().toString(36).slice(2, 7),
        customer_group_id: opts.customerGroups[0].id,
        area_id: opts.areas[0].id,
        channel_id: opts.channels[0].id,
        latitude: '-6.125722840252188',
        longitude: '106.78554763944275',
        location_accuracy: 12,
        ...patch,
    })

    before(async () => {
        const res = await get('/api/customers/form-options')
        opts = res.body

        assert.ok(opts.areas.length > 0, 'tidak ada area — tes tidak bisa jalan')
        assert.ok(opts.channels.length > 0, 'tidak ada channel')
        assert.ok(opts.customerGroups.length > 0, 'tidak ada customer group')
    })

    // Tidak ada endpoint DELETE customer -- penghapusan dilakukan
    // langsung lewat mysql2, sama pola dengan tests/e2e/customer-create.test.js.
    after(async () => {
        if (dibuat.length === 0) return

        const mysql = require('mysql2/promise')
        const c = await mysql.createConnection({
            host: process.env.DB_HOST,
            user: process.env.DB_USER,
            password: process.env.DB_PASS,
            database: process.env.DB_NAME,
        })
        await c.query('DELETE FROM customers WHERE id IN (?)', [dibuat])
        await c.end()

        console.log(`  (bersih-bersih: ${dibuat.length} NOO tes dihapus)`)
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

})
