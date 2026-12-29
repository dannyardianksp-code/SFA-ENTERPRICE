const {
    DataTypes
} = require('sequelize')

const sequelize =
    require('../config/database')

// Master data referensi SAP Sales Employee (SlpCode) -- lihat
// migrations/040. Murni tabel referensi buat admin mencari/memilih kode
// saat mengisi users.sap_slpcode (migrations/036); tidak ada FK ke
// users.
const SapSlpcode =
    sequelize.define(

        'SapSlpcode',

        {

            code: {
                type: DataTypes.STRING
            },

            name: {
                type: DataTypes.STRING
            },

            branch: DataTypes.STRING

        },

        {

            tableName: 'sap_slpcodes',

            freezeTableName: true

        }

    )

module.exports = SapSlpcode
