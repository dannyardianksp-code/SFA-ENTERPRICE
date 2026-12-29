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
        const nilai = 102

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

    test('sap_group_code di luar daftar resmi SAP -> 400, nilai lama tidak berubah', async () => {
        const awal = await kirim('PUT', `/api/channels/${channelId}`, ADMIN_ID, { sap_group_code: 104 })
        assert.strictEqual(awal.status, 200)

        for (const nilai of [101, 109, 999, 'abc', '102x', true, [102], {}]) {
            const res = await kirim('PUT', `/api/channels/${channelId}`, ADMIN_ID, { sap_group_code: nilai })
            assert.strictEqual(res.status, 400, `${JSON.stringify(nilai)}: ${JSON.stringify(res.body)}`)
        }

        const baca = (await get('/api/channels')).body.find((c) => c.id === channelId)
        assert.strictEqual(baca.sap_group_code, 104)
    })

    test('sap_group_code null / string kosong -> dikosongkan; "105" -> diterima sebagai angka', async () => {
        for (const [kirimNilai, harapan] of [['105', 105], ['', null], [106, 106], [null, null]]) {
            const res = await kirim('PUT', `/api/channels/${channelId}`, ADMIN_ID, { sap_group_code: kirimNilai })
            assert.strictEqual(res.status, 200, JSON.stringify(res.body))
            assert.strictEqual(res.body.sap_group_code, harapan)
        }
    })

    test('list_num null / string kosong -> dikosongkan; "12345" -> diterima sebagai angka, tanpa daftar resmi', async () => {
        for (const [kirimNilai, harapan] of [['12345', 12345], ['', null], [999999, 999999], [null, null]]) {
            const res = await kirim('PUT', `/api/channels/${channelId}`, ADMIN_ID, { list_num: kirimNilai })
            assert.strictEqual(res.status, 200, JSON.stringify(res.body))
            assert.strictEqual(res.body.list_num, harapan)
        }

        // Dikembalikan ke kosong supaya tidak mengubah data asli channel.
        await kirim('PUT', `/api/channels/${channelId}`, ADMIN_ID, { list_num: null })
    })

    test('role bukan USER_MANAGER_ROLES -> 403', async () => {
        // USER_ID berperan MD (bukan ADMINISTRATOR), jadi gerbang
        // USER_MANAGER_ROLES harus menolaknya sebelum menyentuh data.
        const res = await kirim('PUT', `/api/channels/${channelId}`, USER_ID, {
            sap_group_code: 103,
        })

        assert.strictEqual(res.status, 403)
    })

})
