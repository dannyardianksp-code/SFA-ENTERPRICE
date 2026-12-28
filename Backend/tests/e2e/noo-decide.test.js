require('dotenv').config({ quiet: true })

const { test, describe, before, after } = require('node:test')
const assert = require('node:assert')
const jwt = require('jsonwebtoken')

const BASE = process.env.TEST_BASE_URL || 'http://localhost:1000'

// Topologi dev database (sama fixture dengan tests/e2e/noo-create.test.js
// dan tests/e2e/hierarchy-access.test.js): JAKARTA (3, SUPERVISOR)
// membawahi TINO (37, MD) dan SUBUR (38, MD). BANDUNG (31, SUPERVISOR)
// membawahi TRIA (32, MD) -- SUBTREE BERBEDA dari JAKARTA, dipakai buat
// tes akses-lintas-subtree (Critical 3).
const JAKARTA = 3
const TINO = 37
const BANDUNG = 31
// USER_ID default 1 (DANNY, role MD) -- BUKAN PLAN_WRITER_ROLES, dipakai
// untuk tes 403 role.
const MD_USER = Number(process.env.TEST_USER_ID || 1)

const authHeader = (userId) => ({
    Authorization: 'Bearer ' + jwt.sign(
        { id: userId },
        process.env.JWT_SECRET,
        { expiresIn: '10m' }
    ),
})

const post = async (path, payload, userId) => {
    const res = await fetch(BASE + path, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...authHeader(userId),
        },
        body: JSON.stringify(payload),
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

/**
 * Menjalankan `kerja(c)` dengan koneksi mysql2 baru, dan MENJAMIN
 * koneksinya ditutup lewat `finally` -- termasuk kalau `kerja` melempar
 * (assertion gagal di tengah tes). Tanpa ini, satu assertion yang gagal
 * meninggalkan koneksi mysql2 menggantung, yang menahan proses `node
 * --test` tetap hidup (event loop tidak pernah kosong) sampai di-SIGKILL
 * dari luar -- persis yang terjadi sebelum fix ini ada (dibuktikan lewat
 * `timeout 90 node --test ...` yang mati kena limit, bukan selesai
 * sendiri, gara-gara SATU tes gagal assert tanpa sempat c.end()).
 */
const withDb = async (kerja) => {
    const c = await db()
    try {
        return await kerja(c)
    } finally {
        await c.end()
    }
}

/**
 * Membuat satu baris customer berstatus PENDING_APPROVAL langsung lewat
 * mysql2 -- tidak lewat POST /api/noo, supaya tiap tes bisa mengontrol
 * persis channel_id/area_id/customer_group_id yang dipakai (termasuk
 * channel dengan sap_group_code NULL/non-NULL).
 */
const buatNooPending = async (c, { channelId = null, areaId = 1, customerGroupId = 1, submittedBy = TINO } = {}) => {
    const cardCode = 'E2E' + Date.now().toString().slice(-6) + Math.floor(Math.random() * 90 + 10)

    const [hasil] = await c.query(
        `INSERT INTO customers
            (name, address, phone, card_code, customer_group_id, area_id, channel_id,
             sap_sync_status, noo_submitted_by, noo_submitted_at, noo_sync_attempts)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, NOW(), 0)`,
        [
            'NOO DECIDE CLAUDE ' + Date.now() + Math.random().toString(36).slice(2, 7),
            'JL TES DECIDE',
            '0812000000',
            cardCode,
            customerGroupId,
            areaId,
            channelId,
            submittedBy,
        ]
    )

    return hasil.insertId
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

describe('POST /api/noo/:id/decide', () => {

    const dibuat = []
    let channelTanpaSapGroupCode
    let channelDenganSapGroupCode

    before(async () => {
        await withDb(async (c) => {

            // Channel tanpa pemetaan SAP: semua channel di dev database
            // SUDAH berupa ini (sap_group_code NULL) -- dipakai apa
            // adanya, bukan fixture baru, jadi dipilih salah satu yang
            // ada.
            const [channels] = await c.query(
                `SELECT id FROM channels WHERE sap_group_code IS NULL LIMIT 1`
            )
            assert.ok(channels.length > 0, 'tidak ada channel sap_group_code NULL -- tes tidak bisa jalan')
            channelTanpaSapGroupCode = channels[0].id

            // Channel DENGAN pemetaan SAP -- tidak ada satu pun channel
            // asli yang punya ini di dev database saat ini, jadi dibuat
            // fixture sementara (dihapus lagi di after()), supaya tes
            // submitter-NULL benar-benar lolos pengecekan channel lebih
            // dulu.
            const [hasilChannel] = await c.query(
                `INSERT INTO channels (code, name, sap_group_code) VALUES (?, ?, ?)`,
                ['E2E', 'E2E DECIDE TEST CHANNEL', 999]
            )
            channelDenganSapGroupCode = hasilChannel.insertId

        })
    })

    after(async () => {
        await withDb(async (c) => {

            if (dibuat.length > 0) {
                await c.query('DELETE FROM noo_sync_logs WHERE customer_id IN (?)', [dibuat])
                await c.query('DELETE FROM customers WHERE id IN (?)', [dibuat])
            }

            if (channelDenganSapGroupCode) {
                await c.query('DELETE FROM channels WHERE id = ?', [channelDenganSapGroupCode])
            }

        })

        console.log(`  (bersih-bersih: ${dibuat.length} NOO decide-test dihapus)`)
    })

    test('REJECT -> sap_sync_status REJECTED, tidak ada panggilan gateway', async () => {
        await withDb(async (c) => {
            const id = await buatNooPending(c, { channelId: channelTanpaSapGroupCode })
            dibuat.push(id)

            const res = await post(`/api/noo/${id}/decide`, { action: 'REJECT', reason: 'alasan tes' }, JAKARTA)

            assert.strictEqual(res.status, 200, JSON.stringify(res.body))

            const [[row]] = await c.query(
                'SELECT sap_sync_status, noo_rejected_reason, noo_decided_by FROM customers WHERE id = ?',
                [id]
            )
            assert.strictEqual(row.sap_sync_status, 'REJECTED')
            assert.strictEqual(row.noo_rejected_reason, 'alasan tes')
            assert.strictEqual(row.noo_decided_by, JAKARTA)

            // Tidak ada panggilan gateway: jalur REJECT tidak pernah
            // memanggil jalankanSinkronKeSap, jadi tidak ada baris
            // NooSyncLog yang tertulis untuk customer ini -- dibuktikan
            // langsung ke tabel, bukan cuma dengan membaca kode.
            const [logs] = await c.query(
                'SELECT COUNT(*) AS n FROM noo_sync_logs WHERE customer_id = ?',
                [id]
            )
            assert.strictEqual(Number(logs[0].n), 0, 'REJECT seharusnya tidak menulis NooSyncLog apa pun')
        })
    })

    test('APPROVE dengan channel.sap_group_code NULL -> 400, status TETAP PENDING_APPROVAL', async () => {
        await withDb(async (c) => {
            const id = await buatNooPending(c, { channelId: channelTanpaSapGroupCode })
            dibuat.push(id)

            const res = await post(`/api/noo/${id}/decide`, { action: 'APPROVE' }, JAKARTA)

            assert.strictEqual(res.status, 400, JSON.stringify(res.body))
            assert.match(res.body.message, /channel/i)

            const [[row]] = await c.query(
                'SELECT sap_sync_status, noo_sync_attempts FROM customers WHERE id = ?',
                [id]
            )
            assert.strictEqual(row.sap_sync_status, 'PENDING_APPROVAL', 'gagal mapping channel harus tidak mengubah status sama sekali')
            assert.strictEqual(row.noo_sync_attempts, 0, 'gagal mapping channel harus tidak menambah attempt sama sekali')
        })
    })

    test('APPROVE dengan submitter.sap_slpcode NULL -> 400, status TETAP PENDING_APPROVAL', async () => {
        await withDb(async (c) => {
            // Dipastikan dulu TINO sungguh tidak punya sap_slpcode di dev
            // database ini -- kalau sudah di-set oleh sesi lain, tes ini
            // tidak membuktikan apa pun.
            const [[submitter]] = await c.query('SELECT sap_slpcode FROM users WHERE id = ?', [TINO])
            assert.strictEqual(submitter.sap_slpcode, null, 'fixture-nya sendiri harus sap_slpcode NULL -- kalau tidak, tes ini tidak membuktikan apa pun')

            const id = await buatNooPending(c, { channelId: channelDenganSapGroupCode })
            dibuat.push(id)

            const res = await post(`/api/noo/${id}/decide`, { action: 'APPROVE' }, JAKARTA)

            assert.strictEqual(res.status, 400, JSON.stringify(res.body))
            assert.match(res.body.message, /slpcode|sales/i)

            const [[row]] = await c.query(
                'SELECT sap_sync_status, noo_sync_attempts FROM customers WHERE id = ?',
                [id]
            )
            assert.strictEqual(row.sap_sync_status, 'PENDING_APPROVAL', 'gagal mapping submitter harus tidak mengubah status sama sekali')
            assert.strictEqual(row.noo_sync_attempts, 0, 'gagal mapping submitter harus tidak menambah attempt sama sekali')
        })
    })

    test('role bukan PLAN_WRITER_ROLES -> 403', async () => {
        await withDb(async (c) => {
            const id = await buatNooPending(c, { channelId: channelTanpaSapGroupCode })
            dibuat.push(id)

            const res = await post(`/api/noo/${id}/decide`, { action: 'REJECT', reason: 'x' }, MD_USER)

            assert.strictEqual(res.status, 403, JSON.stringify(res.body))

            const [[row]] = await c.query('SELECT sap_sync_status FROM customers WHERE id = ?', [id])
            assert.strictEqual(row.sap_sync_status, 'PENDING_APPROVAL', '403 harus tidak mengubah apa pun')
        })
    })

    test('decide 2x pada NOO yang sama (sudah REJECTED) -> 409', async () => {
        await withDb(async (c) => {
            const id = await buatNooPending(c, { channelId: channelTanpaSapGroupCode })
            dibuat.push(id)

            const res1 = await post(`/api/noo/${id}/decide`, { action: 'REJECT', reason: 'pertama' }, JAKARTA)
            assert.strictEqual(res1.status, 200, JSON.stringify(res1.body))

            const res2 = await post(`/api/noo/${id}/decide`, { action: 'REJECT', reason: 'kedua' }, JAKARTA)
            assert.strictEqual(res2.status, 409, JSON.stringify(res2.body))

            const [[row]] = await c.query(
                'SELECT sap_sync_status, noo_rejected_reason FROM customers WHERE id = ?',
                [id]
            )
            assert.strictEqual(row.sap_sync_status, 'REJECTED')
            assert.strictEqual(row.noo_rejected_reason, 'pertama', 'decide kedua tidak boleh menimpa keputusan pertama')
        })
    })

    // Critical 3 review: role PLAN_WRITER_ROLES saja TIDAK CUKUP --
    // supervisor di LUAR subtree submitter-nya harus ditolak 403, sama
    // seperti getById (Task 5) sudah menegakkan ini buat endpoint baca.
    // BANDUNG (31, SUPERVISOR) membawahi TRIA (32), SUBTREE BERBEDA dari
    // JAKARTA -- dipakai sebagai pemutus yang TIDAK berwenang di sini,
    // atas NOO yang noo_submitted_by TINO (anak buah JAKARTA).
    test('decide oleh supervisor di LUAR subtree submitter -> 403', async () => {
        await withDb(async (c) => {
            const id = await buatNooPending(c, { channelId: channelTanpaSapGroupCode, submittedBy: TINO })
            dibuat.push(id)

            const res = await post(`/api/noo/${id}/decide`, { action: 'REJECT', reason: 'lintas subtree' }, BANDUNG)

            assert.strictEqual(res.status, 403, JSON.stringify(res.body))

            const [[row]] = await c.query('SELECT sap_sync_status FROM customers WHERE id = ?', [id])
            assert.strictEqual(row.sap_sync_status, 'PENDING_APPROVAL', '403 lintas subtree harus tidak mengubah apa pun')
        })
    })

    // Review Focus #5 (error gateway saat APPROVE tidak boleh tersangkut di
    // SYNCING): SEBELUMNYA diuji di sini lewat e2e yang mengirim POST
    // APPROVE sungguhan dan BARU SESUDAHNYA memutuskan untuk men-skip kalau
    // server punya SAP_GATEWAY_BASE_URL valid -- cacat (fold-in round 2):
    // terhadap server dengan kredensial gateway sungguhan, request itu
    // SUDAH TERKIRIM duluan sebelum tes sempat skip. Dihapus dan
    // digantikan oleh unit test murni yang me-mock fetch supaya throw
    // (jalur errJaringan) di
    // tests/unit/noo.controller.test.js ("error jaringan (fetch throw)
    // saat POST -> SYNC_FAILED lewat jalur errJaringan, tetap tercatat di
    // NooSyncLog (pengganti e2e live gateway-failure)") -- tidak pernah
    // menyentuh gateway sungguhan sama sekali, under kondisi apa pun.

})
