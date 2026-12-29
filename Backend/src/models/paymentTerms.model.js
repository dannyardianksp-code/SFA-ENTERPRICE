const {
    DataTypes
} = require('sequelize')

const sequelize =
    require('../config/database')

const PaymentTerms =
    sequelize.define(

        'PaymentTerms',

        {

            code: {
                type: DataTypes.STRING
            },

            name: {
                type: DataTypes.STRING
            },

            // Group number payment term di SAP (PaymentTermsGroupCode).
            group_num: DataTypes.INTEGER,

            // ACTIVE (default) / INACTIVE -- sama pola dengan customers.status.
            status: {
                type: DataTypes.ENUM('ACTIVE', 'INACTIVE'),
                defaultValue: 'ACTIVE'
            }

        },

        {

            tableName: 'payment_terms',

            freezeTableName: true,

            // Tabel payment_terms tidak punya created_at / updated_at
            // (lihat migrations/039), jadi Sequelize tidak boleh
            // mengharapkan kolom timestamp.
            timestamps: false

        }

    )

module.exports = PaymentTerms
