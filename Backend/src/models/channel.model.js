const {
    DataTypes
} = require('sequelize')

const sequelize =
    require('../config/database')

const Channel =
    sequelize.define(

        'Channel',

        {

            code: {
                type: DataTypes.STRING
            },

            name: {
                type: DataTypes.STRING
            },

            sap_group_code: DataTypes.INTEGER

        },

        {

            tableName: 'channels',

            freezeTableName: true

        }

    )

module.exports = Channel