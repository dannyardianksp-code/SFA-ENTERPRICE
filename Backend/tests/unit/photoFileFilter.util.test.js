const { test, describe } = require('node:test')
const assert = require('node:assert')

const { photoFileFilter } = require('../../src/middleware/photoFileFilter.util')

describe('photoFileFilter', () => {

    test('fieldname photo + mimetype bukan image: cb(null, false)', () => {
        const req = {}
        const file = { fieldname: 'photo', mimetype: 'application/pdf' }
        let callArgs

        photoFileFilter(req, file, (...args) => { callArgs = args })

        assert.deepStrictEqual(callArgs, [null, false])
    })

    test('fieldname photo_5 + mimetype image: cb(null, true)', () => {
        const req = {}
        const file = { fieldname: 'photo_5', mimetype: 'image/jpeg' }
        let callArgs

        photoFileFilter(req, file, (...args) => { callArgs = args })

        assert.deepStrictEqual(callArgs, [null, true])
    })

    test('fieldname lain (file, buat visit-plans) + mimetype apa pun: cb(null, true)', () => {
        const req = {}
        const file = { fieldname: 'file', mimetype: 'application/vnd.ms-excel' }
        let callArgs

        photoFileFilter(req, file, (...args) => { callArgs = args })

        assert.deepStrictEqual(callArgs, [null, true])
    })

})
