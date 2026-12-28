const { test, describe } = require('node:test')
const assert = require('node:assert')
const { generateCandidateCardCode } = require('../../src/utils/sapCardCode.util')

describe('generateCandidateCardCode', () => {
  test('3 huruf dari nama toko + area + urutan 001 di attempt 0', () => {
    assert.strictEqual(
      generateCandidateCardCode({ storeName: 'WARUNG BUDI JAYA', areaCode: 'JKT', attempt: 0 }),
      'BUDJKT001'
    )
  })
  test('skip kata umum TOKO/WARUNG/UD/CV/PT sebelum ambil 3 huruf', () => {
    assert.strictEqual(
      generateCandidateCardCode({ storeName: 'TOKO SEJAHTERA', areaCode: 'BDG', attempt: 0 }),
      'SEJBDG001'
    )
  })
  test('attempt naik -> urutan 3 digit naik', () => {
    assert.strictEqual(
      generateCandidateCardCode({ storeName: 'BUDI JAYA', areaCode: 'JKT', attempt: 2 }),
      'BUDJKT003'
    )
  })
  test('nama toko kependekan (<3 huruf efektif) -> huruf dipad X', () => {
    assert.strictEqual(
      generateCandidateCardCode({ storeName: 'CV AB', areaCode: 'JKT', attempt: 0 }),
      'ABXJKT001'
    )
  })
})
