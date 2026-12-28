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

describe('PUT /api/channels/:id', () => {

    // Channel sungguhan yang sudah ada dipakai sebagai sasaran tulis, jadi
    // nilai sap_group_code-nya dikembalikan ke nilai semula sesudah tes.
    let channelId
    let sapAwal

    before(async () => {
        const res = await get('/api/channels')
        assert.strictEqual(res.status, 200)
        assert.ok(res.body.length > 0, 'belum ada channel untuk diuji')

        channelId = res.body[0].id
        sapAwal = res.body[0].sap_group_code
    })

    after(async () => {
        if (channelId === undefined) return

        await kirim('PUT', `/api/channels/${channelId}`, ADMIN_ID, {
            sap_group_code: sapAwal,
        })
    })

    test('ADMINISTRATOR set sap_group_code -> tersimpan, round-trip lewat GET', async () => {
        const nilai = 777001

        const put = await kirim('PUT', `/api/channels/${channelId}`, ADMIN_ID, {
            sap_group_code: nilai,
        })

        assert.strictEqual(put.status, 200)
        assert.strictEqual(put.body.sap_group_code, nilai)

        const get1 = await get('/api/channels')
        assert.strictEqual(get1.status, 200)

        const baca = get1.body.find((c) => c.id === channelId)
        assert.ok(baca, 'channel tidak ditemukan di GET /api/channels')
        assert.strictEqual(baca.sap_group_code, nilai)
    })

    test('role bukan USER_MANAGER_ROLES -> 403', async () => {
        // USER_ID berperan MD (bukan ADMINISTRATOR), jadi gerbang
        // USER_MANAGER_ROLES harus menolaknya sebelum menyentuh data.
        const res = await kirim('PUT', `/api/channels/${channelId}`, USER_ID, {
            sap_group_code: 777002,
        })

        assert.strictEqual(res.status, 403)
    })

})
