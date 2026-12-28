const { DataTypes } = require('sequelize')
const db = require('../config/database')

const NooSyncLog = db.define('NooSyncLog', {
    id: {
        type: DataTypes.INTEGER,
        autoIncrement: true,
        primaryKey: true
    },
    customer_id: DataTypes.INTEGER,
    attempt_number: DataTypes.INTEGER,
    request_payload: DataTypes.JSON,
    response_status: DataTypes.INTEGER,
    response_body: DataTypes.JSON,
    sap_code: DataTypes.STRING,
    sap_message: DataTypes.TEXT,
    gateway_request_id: DataTypes.STRING,
    created_at: DataTypes.DATE
}, {
    tableName: 'noo_sync_logs',
    timestamps: false
})

module.exports = NooSyncLog
