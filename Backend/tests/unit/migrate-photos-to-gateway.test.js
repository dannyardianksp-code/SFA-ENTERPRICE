const { test, describe } = require('node:test')
const assert = require('node:assert')

const { scanFieldValuesForLegacyPaths } = require('../../scripts/migrate-photos-to-gateway')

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
