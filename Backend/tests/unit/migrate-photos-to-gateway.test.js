const { test, describe } = require('node:test')
const assert = require('node:assert')

const { scanFieldValuesForLegacyPaths, buatPelacakFile, cekEnvGateway } = require('../../scripts/migrate-photos-to-gateway')

describe('scanFieldValuesForLegacyPaths', () => {

    test('objek campuran: cuma balikin pasangan key-value yang legacy_local, urutan sesuai properti', () => {
        const fieldValues = {
            1: '/uploads/a.jpg',
            2: 'Teks biasa',
            3: 10,
            4: 'https://eksternal/b.jpg',
            5: '/uploads/c.jpg',
        }

        const hasil = scanFieldValuesForLegacyPaths(fieldValues)

        assert.deepStrictEqual(hasil, [
            { key: '1', value: '/uploads/a.jpg' },
            { key: '5', value: '/uploads/c.jpg' },
        ])
    })

    test('objek kosong -> array kosong', () => {
        assert.deepStrictEqual(scanFieldValuesForLegacyPaths({}), [])
    })

})

describe('buatPelacakFile (dedup path lintas rujukan, I6)', () => {

    function pelacakUji(t) {
        t.mock.method(console, 'warn', () => {})
        const upload = t.mock.fn(async (url) => ({ id: 'id_' + url.slice('/uploads/'.length) }))
        const unlink = t.mock.fn(() => {})
        return { pelacak: buatPelacakFile({ upload, unlink }), upload, unlink }
    }

    test('path yang sama dirujuk 2 baris: upload SEKALI, id sama dipakai keduanya', async (t) => {
        const { pelacak, upload } = pelacakUji(t)
        pelacak.daftarkan('/uploads/a.jpg', 'visit-activity')
        pelacak.daftarkan('/uploads/a.jpg', 'visit-activity')

        const r1 = await pelacak.upload('/uploads/a.jpg', 'visit-activity')
        const r2 = await pelacak.upload('/uploads/a.jpg', 'visit-activity')

        assert.strictEqual(upload.mock.callCount(), 1)
        assert.strictEqual(r1.id, 'id_a.jpg')
        assert.strictEqual(r2.id, 'id_a.jpg')
    })

    test('semua rujukan tersimpan -> file di-unlink SEKALI di akhir', async (t) => {
        const { pelacak, unlink } = pelacakUji(t)
        pelacak.daftarkan('/uploads/a.jpg', 'attendance')
        pelacak.daftarkan('/uploads/a.jpg', 'product')
        pelacak.tandaiTersimpan('/uploads/a.jpg')
        pelacak.tandaiTersimpan('/uploads/a.jpg')

        const hasil = pelacak.bersihkan()

        assert.strictEqual(unlink.mock.callCount(), 1)
        assert.match(unlink.mock.calls[0].arguments[0], /a\.jpg$/)
        assert.deepStrictEqual({ dihapus: hasil.dihapus, dipertahankan: hasil.dipertahankan, gagal: hasil.gagal.length }, { dihapus: 1, dipertahankan: 0, gagal: 0 })
    })

    test('baris A tersimpan tapi baris B gagal -> file DIPERTAHANKAN (B masih bisa dimigrasi run berikutnya)', async (t) => {
        const { pelacak, unlink } = pelacakUji(t)
        pelacak.daftarkan('/uploads/a.jpg', 'attendance')
        pelacak.daftarkan('/uploads/a.jpg', 'attendance')
        pelacak.tandaiTersimpan('/uploads/a.jpg') // cuma baris A

        const hasil = pelacak.bersihkan()

        assert.strictEqual(unlink.mock.callCount(), 0)
        assert.strictEqual(hasil.dipertahankan, 1)
    })

    test('tidak ada rujukan yang tersimpan -> file tidak disentuh, tidak dihitung', async (t) => {
        const { pelacak, unlink } = pelacakUji(t)
        pelacak.daftarkan('/uploads/a.jpg', 'product')
        const hasil = pelacak.bersihkan()
        assert.strictEqual(unlink.mock.callCount(), 0)
        assert.deepStrictEqual({ dihapus: hasil.dihapus, dipertahankan: hasil.dipertahankan }, { dihapus: 0, dipertahankan: 0 })
    })

    test('upload gagal tidak di-cache: rujukan berikutnya mencoba lagi', async (t) => {
        t.mock.method(console, 'warn', () => {})
        let ke = 0
        const upload = t.mock.fn(async () => {
            ke += 1
            if (ke === 1) throw new Error('gateway down')
            return { id: 'f_ok' }
        })
        const pelacak = buatPelacakFile({ upload, unlink: () => {} })

        await assert.rejects(() => pelacak.upload('/uploads/a.jpg', 'product'), /gateway down/)
        const r = await pelacak.upload('/uploads/a.jpg', 'product')

        assert.strictEqual(r.id, 'f_ok')
        assert.strictEqual(upload.mock.callCount(), 2)
    })

    test('unlink gagal -> dicatat di gagal (dengan sumber), tidak throw', async (t) => {
        t.mock.method(console, 'warn', () => {})
        const pelacak = buatPelacakFile({
            upload: async () => ({ id: 'x' }),
            unlink: () => { throw new Error('EBUSY') },
        })
        pelacak.daftarkan('/uploads/a.jpg', 'product')
        pelacak.tandaiTersimpan('/uploads/a.jpg')

        const hasil = pelacak.bersihkan()

        assert.deepStrictEqual(hasil.gagal, [{ urlRelatif: '/uploads/a.jpg', sumber: 'product' }])
        assert.strictEqual(hasil.dihapus, 0)
    })

})

describe('cekEnvGateway (pre-flight mode eksekusi, M4)', () => {

    test('env lengkap -> null', () => {
        assert.strictEqual(cekEnvGateway({ FILE_GATEWAY_BASE_URL: 'https://gw', FILE_GATEWAY_API_KEY: 'k' }), null)
    })

    test('env kurang -> pesan yang menyebut env yang kosong', () => {
        const pesan = cekEnvGateway({ FILE_GATEWAY_BASE_URL: 'https://gw' })
        assert.match(pesan, /FILE_GATEWAY_API_KEY/)
        assert.doesNotMatch(pesan, /FILE_GATEWAY_BASE_URL/)
        assert.match(cekEnvGateway({}), /FILE_GATEWAY_BASE_URL, FILE_GATEWAY_API_KEY/)
    })

})
