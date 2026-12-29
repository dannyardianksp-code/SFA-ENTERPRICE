const { test, describe } = require('node:test')
const assert = require('node:assert')

const Customer = require('../../src/models/customer.model')

const SENSITIVE_FIELDS = ['nik', 'npwp_number', 'npwp_nama', 'npwp_alamat', 'credit_line', 'debt_line']

/**
 * Final review #5: nik/npwp_number/npwp_nama/npwp_alamat/credit_line/
 * debt_line harus DIBUANG dari
 * query default Customer (customer.controller.js, visit.controller.js,
 * visitActivity.controller.js, dst memakai Customer.findAll/findByPk polos
 * tanpa override `attributes` -- lihat Global Constraints) -- dan harus
 * BISA diambil balik lewat scope bernama 'withNooSensitiveFields', yang
 * dipakai noo.controller.js exports.getAll/getById.
 *
 * Diuji di level konfigurasi model (Customer._scope), BUKAN lewat query
 * sungguhan ke DB -- lihat tests/README.md soal batasan unit test DB-free.
 * Sequelize sendiri yang membaca _scope ini lewat _injectScope() tiap kali
 * findAll/findByPk/dst dipanggil (lihat node_modules/sequelize/lib/model.js).
 */
describe('Customer model -- defaultScope membuang field sensitif NOO (final review #5)', () => {

  test('defaultScope (dipakai Customer.findAll()/findByPk() polos) mengecualikan nik/npwp_*/credit_line/debt_line', () => {
    assert.ok(Customer._scope.attributes, 'defaultScope harus punya attributes.exclude')
    assert.deepStrictEqual(
      [...Customer._scope.attributes.exclude].sort(),
      [...SENSITIVE_FIELDS].sort()
    )
  })

  test("Customer.scope('withNooSensitiveFields') TIDAK mengecualikan apa pun -- menggantikan defaultScope sepenuhnya (semantik scope Sequelize), bukan menggabungnya", () => {
    const scoped = Customer.scope('withNooSensitiveFields')

    assert.strictEqual(scoped._scope.attributes, undefined)
  })

})
