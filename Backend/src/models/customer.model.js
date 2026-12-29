const { DataTypes } = require('sequelize')
const db = require('../config/database')

const Customer = db.define('Customer', {
    id: {
        type: DataTypes.INTEGER,
        autoIncrement: true,
        primaryKey: true
    },
    code: DataTypes.STRING,
    name: DataTypes.STRING,
    address: DataTypes.TEXT,
    owner_name: DataTypes.STRING,
    phone: DataTypes.STRING,
    latitude: DataTypes.STRING,
    longitude: DataTypes.STRING,
    location_accuracy: DataTypes.DECIMAL(7, 2),
    channel: DataTypes.STRING,
    customer_group_id: DataTypes.INTEGER,

    // ACTIVE (default) / INACTIVE -- toko yang tutup/tidak aktif lagi
    // dinonaktifkan, bukan dihapus, supaya riwayat kunjungan/order-nya
    // tetap utuh. Sama pola dengan users.status.
    status: DataTypes.ENUM('ACTIVE', 'INACTIVE'),

    // Field SAP / New Outlet Order (NOO)
    card_code: DataTypes.STRING,
    sap_group_code: DataTypes.INTEGER,
    sap_sync_status: DataTypes.ENUM('NOT_SYNCED', 'PENDING_APPROVAL', 'REJECTED', 'SYNCING', 'SYNC_FAILED', 'DRY_RUN', 'SYNCED'),
    noo_submitted_by: DataTypes.INTEGER,
    noo_submitted_at: DataTypes.DATE,
    noo_decided_by: DataTypes.INTEGER,
    noo_decided_at: DataTypes.DATE,
    noo_rejected_reason: DataTypes.TEXT,
    noo_sync_attempts: DataTypes.INTEGER,
    noo_sync_started_at: DataTypes.DATE,

    // Field tambahan NOO form expansion (payload BusinessPartner SAP).
    branch: DataTypes.ENUM('BANDUNG', 'JAKARTA'),
    sub_group: DataTypes.ENUM('RITEL', 'GROSIR', 'N_USER', 'NKA', 'LKA'),
    payment_term_id: DataTypes.INTEGER,
    kelurahan: DataTypes.STRING,
    kecamatan: DataTypes.STRING,
    kabupaten: DataTypes.STRING,
    pkp_status: DataTypes.ENUM('PKP', 'NON_PKP'),
    nik: DataTypes.STRING,
    npwp_number: DataTypes.STRING,
    npwp_nama: DataTypes.STRING,
    npwp_alamat: DataTypes.TEXT,
    credit_line: {
        type: DataTypes.DECIMAL(15, 2),
        allowNull: false,
        defaultValue: 0
    },
    debt_line: {
        type: DataTypes.DECIMAL(15, 2),
        allowNull: false,
        defaultValue: 0
    },
    noo_photo_url: DataTypes.STRING,

    // Diisi manual oleh controller update, bukan oleh Sequelize.
    // `timestamps: false` dipertahankan: menyalakannya memaksa adanya
    // created_at juga, sedangkan customer lama tidak punya waktu
    // pembuatan dan kolom itu akan terpaksa diisi tanggal palsu.
    updated_at: DataTypes.DATE,
    updated_by: DataTypes.INTEGER
}, {
    tableName: 'customers',
    timestamps: false,

    // Final review #5: nik/npwp_*/credit_line/debt_line DIBUANG dari query
    // default -- endpoint LAIN (customer.controller.js, visit.controller.js,
    // visitActivity.controller.js, dst) punya aturan akses yang LEBIH LUAS
    // dari gerbang submitter/subtree NOO sendiri, jadi tanpa ini siapa pun
    // yang bisa lihat satu customer lewat endpoint itu ikut bisa baca
    // NIK/NPWP-nya, menembus gerbang akses NOO. Endpoint NOO sendiri
    // (noo.controller.js exports.getAll/getById, dan baris yang dipakai
    // untuk membentuk payload SAP) secara eksplisit memakai
    // `.scope('withNooSensitiveFields')` untuk mengambilnya balik.
    defaultScope: {
        attributes: {
            exclude: ['nik', 'npwp_number', 'npwp_nama', 'npwp_alamat', 'credit_line', 'debt_line'],
        },
    },
    scopes: {
        // Sequelize TIDAK menggabung defaultScope dengan scope bernama --
        // memanggil .scope(name) MENGGANTI defaultScope sepenuhnya, jadi
        // scope kosong ini sudah cukup buat mendapatkan semua kolom
        // kembali (tidak ada exclude yang diterapkan).
        withNooSensitiveFields: {},
    },
})

module.exports = Customer