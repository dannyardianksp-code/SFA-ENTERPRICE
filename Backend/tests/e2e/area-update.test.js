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

describe('PUT /api/areas/:id', () => {

    // Area sungguhan yang sudah ada dipakai sebagai sasaran tulis, jadi
    // rayon/wilayah-nya dikembalikan ke nilai semula sesudah tes.
    let areaId
    let rayonAwal
    let wilayahAwal

    before(async () => {
        const res = await get('/api/areas')
        assert.strictEqual(res.status, 200)
        assert.ok(res.body.length > 0, 'belum ada area untuk diuji')

        areaId = res.body[0].id
        rayonAwal = res.body[0].rayon
        wilayahAwal = res.body[0].wilayah
    })

    after(async () => {
        if (areaId === undefined) return

        await kirim('PUT', `/api/areas/${areaId}`, ADMIN_ID, {
            rayon: rayonAwal,
            wilayah: wilayahAwal,
        })
    })

    test('ADMINISTRATOR set rayon & wilayah -> tersimpan, round-trip lewat GET', async () => {
        const put = await kirim('PUT', `/api/areas/${areaId}`, ADMIN_ID, {
            rayon: 'Rayon Tes',
            wilayah: 'Wilayah Tes',
        })

        assert.strictEqual(put.status, 200, JSON.stringify(put.body))
        assert.strictEqual(put.body.rayon, 'Rayon Tes')
        assert.strictEqual(put.body.wilayah, 'Wilayah Tes')

        const get1 = await get('/api/areas')
        assert.strictEqual(get1.status, 200)

        const baca = get1.body.find((a) => a.id === areaId)
        assert.ok(baca, 'area tidak ditemukan di GET /api/areas')
        assert.strictEqual(baca.rayon, 'Rayon Tes')
        assert.strictEqual(baca.wilayah, 'Wilayah Tes')
    })

    test('rayon / wilayah string kosong -> dikosongkan jadi null', async () => {
        const isi = await kirim('PUT', `/api/areas/${areaId}`, ADMIN_ID, {
            rayon: 'Rayon Lain',
            wilayah: 'Wilayah Lain',
        })
        assert.strictEqual(isi.status, 200, JSON.stringify(isi.body))

        const kosong = await kirim('PUT', `/api/areas/${areaId}`, ADMIN_ID, {
            rayon: '',
            wilayah: '',
        })

        assert.strictEqual(kosong.status, 200, JSON.stringify(kosong.body))
        assert.strictEqual(kosong.body.rayon, null)
        assert.strictEqual(kosong.body.wilayah, null)
    })

    test('role bukan USER_MANAGER_ROLES -> 403', async () => {
        const res = await kirim('PUT', `/api/areas/${areaId}`, USER_ID, {
            rayon: 'Tidak Boleh',
        })

        assert.strictEqual(res.status, 403)
    })

})
