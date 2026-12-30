const { test, describe } = require('node:test')
const assert = require('node:assert')
const { generateCandidateCardCode } = require('../../src/utils/sapCardCode.util')

describe('generateCandidateCardCode', () => {
  test('channelCode + areaCode + urutan 001 di attempt 0', () => {
    assert.strictEqual(
      generateCandidateCardCode({ channelCode: 'GT', areaCode: 'JKT', attempt: 0 }),
      'GTJKT001'
    )
  })
  test('channelCode lain tetap dipakai apa adanya (tidak dari nama toko)', () => {
    assert.strictEqual(
      generateCandidateCardCode({ channelCode: 'MT', areaCode: 'BDG', attempt: 0 }),
      'MTBDG001'
    )
  })
  test('attempt naik -> urutan 3 digit naik', () => {
    assert.strictEqual(
      generateCandidateCardCode({ channelCode: 'GT', areaCode: 'JKT', attempt: 2 }),
      'GTJKT003'
    )
  })
  test('channelCode 3 huruf (IND) tidak dipotong/dipad', () => {
    assert.strictEqual(
      generateCandidateCardCode({ channelCode: 'IND', areaCode: 'JKT', attempt: 0 }),
      'INDJKT001'
    )
  })
})
