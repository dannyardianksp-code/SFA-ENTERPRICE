const { QueryTypes } = require('sequelize')

const db = require('../config/database')

const {
    sendError,
    sendServerError,
} = require('../utils/response.util')

const {
    FIELD_ROLES,
    assertAreaChannelAccess,
} = require('../utils/access.util')

const {
    formatCustomerCode,
    isValidCodeSegment,
} = require('../utils/customer-code.util')

const {
    generateCandidateCardCode,
} = require('../utils/sapCardCode.util')

const {
    validateCreatePayload,
} = require('./customer.controller')

const Customer =
    require('../models/customer.model')

const User =
    require('../models/user.model')

const Area =
    require('../models/area.model')

const Channel =
    require('../models/channel.model')

const CustomerGroup =
    require('../models/customerGroup.model')

const Class =
    require('../models/class.model')

// ======================
// CREATE NOO (New Outlet Order)
// ======================

// Lokal, bukan diimpor dari customer.controller.js -- konvensi proyek:
// tiap controller punya konstanta percobaannya sendiri (lihat brief
// Task 4, Global Constraints).
const MAX_CODE_ATTEMPTS = 3

/**
 * Sama persis dengan nextSequenceForYear di customer.controller.js:248 --
 * nomor urut tertinggi untuk tahun tertentu, satu deret global.
 */
const nextSequenceForYear = async (year) => {

    const yy = String(year).padStart(2, '0')

    const rows = await db.query(
        `SELECT MAX(CAST(RIGHT(SUBSTRING_INDEX(code, '-', -1), 4) AS UNSIGNED)) AS maxSeq
           FROM customers
          WHERE SUBSTRING_INDEX(code, '-', -1) LIKE :pattern`,
        {
            replacements: { pattern: `${yy}%` },
            type: QueryTypes.SELECT,
        }
    )

    return Number(rows[0]?.maxSeq || 0) + 1

}

/**
 * Sama persis dengan findUserWithAreas di customer.controller.js:469 --
 * tidak diekspor dari sana (privat), jadi dicopy di sini. Bentuk yang
 * dibutuhkan assertAreaChannelAccess.
 */
const findUserWithAreas = (id) =>
    User.findByPk(id, {
        include: [
            {
                model: Area,
                as: 'AssignedAreas',
                attributes: ['id'],
                through: { attributes: [] },
            },
        ],
    })

exports.create =
async (req, res) => {

    try {

        if (!FIELD_ROLES.includes(req.user.role)) {
            return sendError(
                res,
                403,
                'Hanya role lapangan (MD/SPG/SALES) yang boleh mengajukan New Outlet Order.'
            )
        }

        const { errors, values } = validateCreatePayload(req.body)

        if (errors.length > 0) {
            return sendError(res, 400, errors[0])
        }

        const user = await findUserWithAreas(req.user.id)

        if (!user) {
            return sendError(res, 404, 'User tidak ditemukan.')
        }

        // Invarian yang sama dengan customer.controller.js exports.create
        // (line ~286-294) dan visit.controller.js -- NOO tetap jalur
        // pembuatan customer, jadi role dibatasi (RESTRICTED_ROLES) hanya
        // boleh mengajukan untuk area+channel yang di-assign ke mereka.
        const ditolak = assertAreaChannelAccess(
            user,
            values.areaId,
            values.channelId
        )

        if (ditolak) {
            return sendError(res, ditolak.status, ditolak.message)
        }

        // Referensi dibutuhkan untuk MEMBENTUK code (SFA) dan card_code
        // (SAP) -- bukan cuma validasi keberadaan.
        const [group, area, channel, kelas] = await Promise.all([
            CustomerGroup.findByPk(values.customerGroupId),
            Area.findByPk(values.areaId),
            Channel.findByPk(values.channelId),
            values.classId ? Class.findByPk(values.classId) : Promise.resolve(null),
        ])

        if (!group) return sendError(res, 400, 'Customer group tidak ditemukan.')
        if (!area) return sendError(res, 400, 'Area tidak ditemukan.')
        if (!channel) return sendError(res, 400, 'Channel tidak ditemukan.')
        if (values.classId && !kelas) return sendError(res, 400, 'Class tidak ditemukan.')

        if (!group.code) {
            return sendError(
                res,
                400,
                `Customer group "${group.name}" belum punya kode.`
            )
        }

        // formatCustomerCode melempar bila kode bukan huruf A-Z murni.
        // Diperiksa SEBELUM loop retry supaya sales dapat 400 yang jelas,
        // bukan 500 opaque -- sama alasan dengan customer.controller.js.
        const kodeTidakValid = [
            ['Customer group', group.name, group.code],
            ['Area', area.name, area.code],
            ['Channel', channel.name, channel.code],
        ].find(([, , code]) => !isValidCodeSegment(code))

        if (kodeTidakValid) {
            const [label, nama, code] = kodeTidakValid

            return sendError(
                res,
                400,
                `Kode ${label} "${nama}" tidak valid (${JSON.stringify(code)}). ` +
                `Kode hanya boleh huruf A-Z. Hubungi administrator.`
            )
        }

        const year = new Date().getFullYear() % 100

        let created = null
        let lastError = null

        // SATU loop retry untuk DUA kode sekaligus: code (SFA) dan
        // card_code (kandidat SAP). Tabrakan pada salah satu kolom unique
        // memicu percobaan berikutnya, yang meregenerasi KEDUANYA --
        // jaga-jaga submit bersamaan dari nama+area yang identik juga
        // ikut menggeser nomor urut card_code, bukan cuma code.
        for (let attempt = 1; attempt <= MAX_CODE_ATTEMPTS; attempt++) {

            const sequence = await nextSequenceForYear(year)

            const code = formatCustomerCode({
                groupCode: group.code,
                areaCode: area.code,
                channelCode: channel.code,
                year,
                sequence,
            })

            // generateCandidateCardCode 0-based (attempt 0 -> ...001) --
            // lihat tests/unit/sapCardCode.util.test.js. Loop di sini
            // 1-based (mirror customer.controller.js), jadi dikurangi 1.
            const cardCode = generateCandidateCardCode({
                storeName: values.name,
                areaCode: area.code,
                attempt: attempt - 1,
            })

            try {

                created = await Customer.create({
                    code,
                    card_code: cardCode,
                    sap_sync_status: 'PENDING_APPROVAL',
                    noo_submitted_by: req.user.id,
                    noo_submitted_at: new Date(),
                    name: values.name,
                    address: values.address,
                    owner_name: values.ownerName,
                    phone: values.phone,
                    latitude: String(values.latitude),
                    longitude: String(values.longitude),
                    location_accuracy: values.locationAccuracy,
                    customer_group_id: values.customerGroupId,
                    area_id: values.areaId,
                    channel_id: values.channelId,
                    class_id: values.classId,
                })

                break

            } catch (err) {

                lastError = err

                if (err?.name !== 'SequelizeUniqueConstraintError') {
                    throw err
                }

                // code dan card_code adalah SATU-SATUNYA kolom unique yang
                // disentuh insert ini, jadi SequelizeUniqueConstraintError
                // di sini pasti salah satunya -- tidak ada constraint lain
                // yang bisa dilanggar baris baru ini.
                //
                // err.fields/err.errors[*].path TIDAK dipakai untuk
                // menyaring field 'code'/'card_code' secara ketat: pada
                // mysql2, err.fields berisi NAMA INDEX
                // ({ uniq_customers_card_code: ... }, { uq_customers_code: ... }),
                // bukan nama kolom -- dibuktikan lewat log server saat
                // menulis tes ini. Dicocokkan via substring 'code' pada
                // nama index/field supaya tidak salah menolak collision
                // yang sah sebagai constraint "lain".
                const fieldNames = err.fields
                    ? Object.keys(err.fields)
                    : (err.errors || []).map(e => e.path)

                const bukanCodeAtauCardCode =
                    fieldNames.length > 0 &&
                    fieldNames.every(f => !String(f).toLowerCase().includes('code'))

                if (bukanCodeAtauCardCode) {
                    throw err
                }

                // lanjut ke percobaan berikutnya
            }

        }

        if (!created) {

            console.error('[CREATE NOO] gagal kode unik', lastError)

            return sendError(
                res,
                500,
                'Gagal generate kode unik, coba lagi.'
            )

        }

        res.status(201).json(created)

    } catch (err) {

        return sendServerError(res, err, 'CREATE NOO')

    }

}
