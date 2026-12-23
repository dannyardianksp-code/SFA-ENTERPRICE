const { test, describe } = require('node:test')
const assert = require('node:assert')

const { classifyPhotoValue, collectGatewayIds, applyResolvedLink } = require('../../src/utils/photoValue.util')

describe('classifyPhotoValue', () => {

    test('null dan undefined dianggap empty', () => {
        assert.strictEqual(classifyPhotoValue(null), 'empty')
        assert.strictEqual(classifyPhotoValue(undefined), 'empty')
    })

    test('string kosong dianggap empty', () => {
        assert.strictEqual(classifyPhotoValue(''), 'empty')
    })

    test('URL https dianggap external', () => {
        assert.strictEqual(classifyPhotoValue('https://x/y.jpg'), 'external')
    })

    test('URL http dianggap external', () => {
        assert.strictEqual(classifyPhotoValue('http://x/y.jpg'), 'external')
    })

    test('path /uploads/ dianggap legacy_local', () => {
        assert.strictEqual(classifyPhotoValue('/uploads/x.jpg'), 'legacy_local')
    })

    test('nilai bukan string (data rusak) dianggap empty, tidak throw', () => {
        for (const v of [123, 0, true, {}, ['f_1'], { id: 'f_1' }]) {
            assert.strictEqual(classifyPhotoValue(v), 'empty')
        }
    })

    test('applyResolvedLink: nilai bukan string dikembalikan apa adanya', () => {
        const obj = { x: 1 }
        assert.strictEqual(applyResolvedLink(obj, new Map()), obj)
        assert.strictEqual(applyResolvedLink(42, new Map()), 42)
    })

    test('nilai lain dianggap gateway_id', () => {
        assert.strictEqual(classifyPhotoValue('f_abc123'), 'gateway_id')
    })

})

describe('collectGatewayIds', () => {

    test('ambil gateway id unik sesuai urutan insersi, buang yang bukan gateway id', () => {
        const hasil = collectGatewayIds([null, 'https://x', '/uploads/a.jpg', 'f_1', 'f_1', 'f_2'])

        assert.deepStrictEqual(hasil, ['f_1', 'f_2'])
    })

})

describe('applyResolvedLink', () => {

    test('gateway id yang ada di map: dikembalikan url-nya', () => {
        const linkMap = new Map([['f_1', 'https://cdn/f_1.jpg']])

        assert.strictEqual(applyResolvedLink('f_1', linkMap), 'https://cdn/f_1.jpg')
    })

    test('gateway id yang value-nya null di map: dikembalikan null', () => {
        const linkMap = new Map([['f_1', null]])

        assert.strictEqual(applyResolvedLink('f_1', linkMap), null)
    })

    test('gateway id yang tidak ada key-nya di map (missing): dikembalikan null', () => {
        const linkMap = new Map([['f_lain', 'https://cdn/lain.jpg']])

        assert.strictEqual(applyResolvedLink('f_1', linkMap), null)
    })

    test('value external, legacy, dan empty: dikembalikan apa adanya tanpa menyentuh map', () => {
        const linkMap = new Map()
        let sentuhan = 0
        linkMap.get = (key) => { sentuhan++; return Map.prototype.get.call(linkMap, key) }

        assert.strictEqual(applyResolvedLink('https://x/y.jpg', linkMap), 'https://x/y.jpg')
        assert.strictEqual(applyResolvedLink('/uploads/x.jpg', linkMap), '/uploads/x.jpg')
        assert.strictEqual(applyResolvedLink('', linkMap), '')
        assert.strictEqual(applyResolvedLink(null, linkMap), null)
        assert.strictEqual(applyResolvedLink(undefined, linkMap), undefined)
        assert.strictEqual(sentuhan, 0)
    })

})
