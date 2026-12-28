const { test, describe } = require('node:test')
const assert = require('node:assert')
const { buildBusinessPartnerPayload, buildIdempotencyKey } = require('../../src/controllers/noo.controller')

describe('buildIdempotencyKey', () => {
  test('format persis noo-{id}-attempt-{n}', () => {
    assert.strictEqual(buildIdempotencyKey(42, 1), 'noo-42-attempt-1')
  })
})

describe('buildBusinessPartnerPayload', () => {
  test('groupCode dari channel.sap_group_code, UDF dari channel/customerGroup/area/submitter', () => {
    const payload = buildBusinessPartnerPayload(
      { card_code: 'ABCJKT001', name: 'TOKO A', address: 'JL A', phone: '0812' },
      {
        channel: { code: 'GT', sap_group_code: 102 },
        area: { code: 'JKT' },
        customerGroup: { code: 'REG' },
        submitter: { sap_slpcode: 'S001' },
      }
    )
    assert.strictEqual(payload.cardCode, 'ABCJKT001')
    assert.strictEqual(payload.groupCode, 102)
    assert.strictEqual(payload.udf.U_IDU_CC_CHANNEL, 'GT')
    assert.strictEqual(payload.udf.U_IDU_CC_GRPCUST, 'REG')
    assert.strictEqual(payload.udf.U_IDU_CC_SALESMAN, 'S001')
    assert.strictEqual(payload.udf.U_IDU_AREA, 'JKT')
    assert.strictEqual(payload.shipTo[0].street, 'JL A')
  })
})
