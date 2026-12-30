const { Op, QueryTypes } = require('sequelize')

const {
    sendError,
    sendServerError,
} = require('../utils/response.util')

/**
 * Brief Task 6 ini merujuk ke `sendLockConflict` seolah ia helper yang
 * sudah diekspor dari suatu tempat ("check where user.routes.js imports
 * it from and reuse the same import") -- nyatanya fungsi itu didefinisikan
 * LOKAL di dalam user.routes.js (tidak di-module.exports, tidak ada di
 * response.util.js). Mengimpornya dari situ berarti nge-require sebuah
 * route file dari controller, cuma demi satu helper kecil. Jadi
 * didefinisikan ulang di sini, PERSIS pola & pesan yang sama (503 +
 * Retry-After), bukan diimpor dari user.routes.js.
 */
const sendLockConflict = (res) => {

    res.set('Retry-After', '1')

    return sendError(
        res,
        503,
        'Sistem sedang memproses perubahan lain pada NOO ini. Silakan coba lagi.'
    )

}

const {
    FIELD_ROLES,
    PLAN_WRITER_ROLES,
    assertAreaChannelAccess,
    resolveSubordinateUserIds,
    ownerWhere,
    assertWithinSubtree,
} = require('../utils/access.util')

const {
    formatCustomerCode,
    isValidCodeSegment,
} = require('../utils/customer-code.util')

const {
    generateCandidateCardCode,
    cardCodePrefix,
} = require('../utils/sapCardCode.util')

const {
    validateCreatePayload,
    nextSequenceForYear,
    findUserWithAreas,
} = require('./customer.controller')

const Customer =
    require('../models/customer.model')

const Area =
    require('../models/area.model')

const Channel =
    require('../models/channel.model')

const CustomerGroup =
    require('../models/customerGroup.model')

const Class =
    require('../models/class.model')

const User =
    require('../models/user.model')

const PaymentTerms =
    require('../models/paymentTerms.model')

const NooSyncLog =
    require('../models/nooSyncLog.model')

const db =
    require('../config/database')

const {
    withShortLockWait,
    isLockConflictError,
} = require('../utils/lock.util')

const {
    createBusinessPartner,
    getBusinessPartner,
    updateBusinessPartnerAddresses,
    SapGatewayError,
} = require('../services/sapGateway.service')

const fileGateway = require('../services/fileGateway.service')
const { storePhoto, deleteStoredPhoto } = require('../utils/photoUpload.util')
const { collectGatewayIds, applyResolvedLink } = require('../utils/photoValue.util')

// Sama pola dengan resolveProductPhotos di product.controller.js -- satu
// field foto per baris, bukan dua seperti attendance (clock_in/clock_out).
async function resolveNooPhotos(rows) {
    const ids = collectGatewayIds(rows.map(r => r.noo_photo_url))
    const linkMap = await fileGateway.resolveLinks(ids)
    for (const r of rows) r.noo_photo_url = applyResolvedLink(r.noo_photo_url, linkMap)
}

// Sama pola dengan CUSTOMER_RELATIONS di customer.controller.js --
// attributes dibatasi sengaja supaya hash password User tidak pernah
// ikut terkirim (lihat tests/README.md, bug yang pernah nyata terjadi).
const NOO_RELATIONS = [
    { model: Area, attributes: ['id', 'code', 'name'] },
    { model: Channel, attributes: ['id', 'code', 'name'] },
    { model: CustomerGroup, attributes: ['id', 'code', 'name'] },
    { model: PaymentTerms, attributes: ['id', 'code', 'name'] },
    { model: User, as: 'NooSubmittedBy', attributes: ['id', 'name'] },
    { model: User, as: 'NooDecidedBy', attributes: ['id', 'name'] },
]

// ======================
// CREATE NOO (New Outlet Order)
// ======================

// Lokal, bukan diimpor dari customer.controller.js -- konvensi proyek:
// tiap controller punya konstanta percobaannya sendiri (lihat brief
// Task 4, Global Constraints).
const MAX_CODE_ATTEMPTS = 3

// Nilai sah sap_sync_status untuk BARIS NOO, sengaja TANPA 'NOT_SYNCED' --
// baris ber-status itu adalah customer biasa yang tidak pernah diajukan
// lewat NOO (lihat Global Constraints Task 5), jadi tidak boleh bisa
// diminta lewat ?status= juga.
const NOO_SAP_SYNC_STATUSES = [
    'PENDING_APPROVAL',
    'REJECTED',
    'SYNCING',
    'SYNC_FAILED',
    'DRY_RUN',
    'SYNCED',
]

/**
 * Nomor urut TERTINGGI yang sudah dipakai di customers.card_code untuk satu
 * prefix (3 huruf + kode area), atau 0 kalau belum ada -- pola yang sama
 * dengan nextSequenceForYear untuk kolom `code`. Titik mulai pencarian
 * kandidat WAJIB dari sini: mulai dari 001 dengan 3 percobaan berarti
 * outlet ke-4 dengan prefix+area yang sama tidak akan pernah bisa diajukan
 * (baris REJECTED juga tetap memegang kodenya).
 *
 * @param {string} prefix hasil cardCodePrefix
 * @returns {Promise<number>}
 */
const suffixCardCodeTertinggi = async (prefix) => {

    const rows = await db.query(
        `SELECT MAX(CAST(SUBSTRING(card_code, :awalSuffix) AS UNSIGNED)) AS maxSuffix
           FROM customers
          WHERE LEFT(card_code, :panjangPrefix) = :prefix
            AND SUBSTRING(card_code, :awalSuffix) REGEXP '^[0-9]+$'`,
        {
            replacements: {
                prefix,
                panjangPrefix: prefix.length,
                awalSuffix: prefix.length + 1,
            },
            type: QueryTypes.SELECT,
        }
    )

    return Number(rows[0]?.maxSuffix || 0)

}

const BRANCH_VALUES = ['BANDUNG', 'JAKARTA']
const SUB_GROUP_VALUES = ['RITEL', 'GROSIR', 'N_USER', 'NKA', 'LKA']
const PKP_STATUS_VALUES = ['PKP', 'NON_PKP']

// Lokal, bukan diimpor dari customer.controller.js -- parsePositiveInt di
// sana tidak diekspor (lihat brief Task 3).
const parsePositiveInt = (value) => {
    if (value === undefined || value === null || String(value).trim() === '') {
        return null
    }

    const n = Number(value)

    return Number.isInteger(n) && n > 0 ? n : null
}

const trimOrNull = (v) => typeof v === 'string' ? (v.trim() || null) : null

/**
 * Validasi field-field NOO form expansion (brief Task 3), PURE --
 * sama gaya dengan validateCreatePayload di customer.controller.js. Truth
 * table persis brief, tidak direderivasi di sini:
 *  - branch, sub_group, payment_term_id, kelurahan, kecamatan, kabupaten,
 *    pkp_status: WAJIB selalu.
 *  - nik: wajib HANYA kalau pkp_status === 'NON_PKP'.
 *  - npwp_number/npwp_nama/npwp_alamat: wajib BERTIGA HANYA kalau
 *    pkp_status === 'PKP'.
 *
 * payment_term_id di sini HANYA diperiksa bentuknya (positive int) --
 * keberadaannya di tabel payment_terms dicek di exports.create lewat
 * PaymentTerms.findByPk, sama pola dengan customer_group_id/area_id/
 * channel_id di validateCreatePayload.
 *
 * @param {object} body req.body
 * @returns {{errors: string[], values: object}}
 */
const validateNooExpansionFields = (body = {}) => {

    const errors = []

    const branch = typeof body.branch === 'string' ? body.branch.trim() : ''

    if (!BRANCH_VALUES.includes(branch)) {
        errors.push('Branch wajib diisi dan harus BANDUNG atau JAKARTA.')
    }

    const subGroup = typeof body.sub_group === 'string' ? body.sub_group.trim() : ''

    if (!SUB_GROUP_VALUES.includes(subGroup)) {
        errors.push('Sub group wajib diisi dan harus salah satu dari RITEL, GROSIR, N_USER, NKA, LKA.')
    }

    const paymentTermId = parsePositiveInt(body.payment_term_id)

    if (paymentTermId === null) {
        errors.push('Payment term wajib dipilih.')
    }

    const kelurahan = typeof body.kelurahan === 'string' ? body.kelurahan.trim() : ''
    const kecamatan = typeof body.kecamatan === 'string' ? body.kecamatan.trim() : ''
    const kabupaten = typeof body.kabupaten === 'string' ? body.kabupaten.trim() : ''

    if (!kelurahan) errors.push('Kelurahan wajib diisi.')
    if (!kecamatan) errors.push('Kecamatan wajib diisi.')
    if (!kabupaten) errors.push('Kabupaten wajib diisi.')

    const pkpStatus = typeof body.pkp_status === 'string' ? body.pkp_status.trim() : ''

    if (!PKP_STATUS_VALUES.includes(pkpStatus)) {
        errors.push('Status PKP wajib diisi dan harus PKP atau NON_PKP.')
    }

    const nik = trimOrNull(body.nik)
    const npwpNumber = trimOrNull(body.npwp_number)
    const npwpNama = trimOrNull(body.npwp_nama)
    const npwpAlamat = trimOrNull(body.npwp_alamat)

    if (pkpStatus === 'NON_PKP' && !nik) {
        errors.push('NIK wajib diisi untuk status PKP NON_PKP.')
    }

    if (pkpStatus === 'PKP' && (!npwpNumber || !npwpNama || !npwpAlamat)) {
        errors.push('Nomor NPWP, nama NPWP, dan alamat NPWP wajib diisi untuk status PKP.')
    }

    // Final review #2: NIK/NPWP yang bertentangan dengan pkp_status DIBUANG
    // di sini (bukan error) -- NON_PKP tidak boleh menyimpan/mengirim NPWP
    // ke SAP sama sekali walau sisa form-nya terlanjur mengirim nilai lama,
    // dan sebaliknya PKP tidak boleh menyimpan NIK. Cuma satu yang berlaku
    // sesuai pkp_status, persis intent truth table brief Task 3.
    const nikFinal = pkpStatus === 'PKP' ? null : nik
    const npwpNumberFinal = pkpStatus === 'NON_PKP' ? null : npwpNumber
    const npwpNamaFinal = pkpStatus === 'NON_PKP' ? null : npwpNama
    const npwpAlamatFinal = pkpStatus === 'NON_PKP' ? null : npwpAlamat

    return {
        errors,
        values: {
            branch,
            subGroup,
            paymentTermId,
            kelurahan,
            kecamatan,
            kabupaten,
            pkpStatus,
            nik: nikFinal,
            npwpNumber: npwpNumberFinal,
            npwpNama: npwpNamaFinal,
            npwpAlamat: npwpAlamatFinal,
        },
    }

}

exports.create =
async (req, res) => {

    let fotoBaru

    try {

        if (!FIELD_ROLES.includes(req.user.role)) {
            return sendError(
                res,
                403,
                'Hanya role lapangan (MD/SPG/SALES) yang boleh mengajukan New Outlet Order.'
            )
        }

        const { errors, values } = validateCreatePayload(req.body)
        const nooFields = validateNooExpansionFields(req.body)

        errors.push(...nooFields.errors)

        if (errors.length > 0) {
            return sendError(res, 400, errors[0])
        }

        // Sama pola dengan attendance clock-in: foto wajib, dicek SEBELUM
        // kerja berat (lookup user/area/channel/dst) -- lihat brief Task 4.
        if (!req.file) {
            return sendError(res, 400, 'Foto wajib diisi untuk mengajukan New Outlet Order.')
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
        const [group, area, channel, kelas, paymentTerm] = await Promise.all([
            CustomerGroup.findByPk(values.customerGroupId),
            Area.findByPk(values.areaId),
            Channel.findByPk(values.channelId),
            values.classId ? Class.findByPk(values.classId) : Promise.resolve(null),
            PaymentTerms.findByPk(nooFields.values.paymentTermId),
        ])

        if (!group) return sendError(res, 400, 'Customer group tidak ditemukan.')
        if (!area) return sendError(res, 400, 'Area tidak ditemukan.')
        if (!channel) return sendError(res, 400, 'Channel tidak ditemukan.')
        if (values.classId && !kelas) return sendError(res, 400, 'Class tidak ditemukan.')
        if (!paymentTerm) return sendError(res, 400, 'Payment term tidak ditemukan.')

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

        // Disimpan SEKALI, sebelum loop retry kode -- req.file-nya sama di
        // tiap percobaan, cuma code/card_code kandidat yang berubah.
        fotoBaru = await storePhoto(req.file.buffer, req.file.originalname, req.file.mimetype, 'noo')

        const year = new Date().getFullYear() % 100

        let created = null
        let lastError = null

        // SATU loop retry untuk DUA kode sekaligus: code (SFA) dan
        // card_code (kandidat SAP). Tabrakan pada salah satu kolom unique
        // memicu percobaan berikutnya, yang membaca ulang nomor tertinggi
        // KEDUANYA. Batas percobaannya hanya untuk balapan submit
        // bersamaan, bukan untuk menyisir nomor yang sudah terpakai.
        const prefixCardCode = cardCodePrefix({
            channelCode: channel.code,
            areaCode: area.code,
        })

        for (let attempt = 1; attempt <= MAX_CODE_ATTEMPTS; attempt++) {

            const sequence = await nextSequenceForYear(year)

            const code = formatCustomerCode({
                groupCode: group.code,
                areaCode: area.code,
                channelCode: channel.code,
                year,
                sequence,
            })

            // generateCandidateCardCode 0-based (attempt 0 -> ...001),
            // jadi nomor tertinggi N menghasilkan urutan N+1.
            const cardCode = generateCandidateCardCode({
                channelCode: channel.code,
                areaCode: area.code,
                attempt: await suffixCardCodeTertinggi(prefixCardCode),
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
                    branch: nooFields.values.branch,
                    sub_group: nooFields.values.subGroup,
                    payment_term_id: nooFields.values.paymentTermId,
                    kelurahan: nooFields.values.kelurahan,
                    kecamatan: nooFields.values.kecamatan,
                    kabupaten: nooFields.values.kabupaten,
                    pkp_status: nooFields.values.pkpStatus,
                    nik: nooFields.values.nik,
                    npwp_number: nooFields.values.npwpNumber,
                    npwp_nama: nooFields.values.npwpNama,
                    npwp_alamat: nooFields.values.npwpAlamat,
                    noo_photo_url: fotoBaru,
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

            // Foto sudah kepalang tersimpan tapi barisnya batal tercipta --
            // jangan jadi sampah permanen (sama pola dengan attendance/product).
            if (fotoBaru) await deleteStoredPhoto(fotoBaru)

            return sendError(
                res,
                500,
                'Gagal generate kode unik, coba lagi.'
            )

        }

        // Baris sudah tersimpan dan merujuk foto ini -- kegagalan apa pun
        // sesudah titik ini TIDAK boleh menghapusnya lewat catch.
        fotoBaru = undefined

        res.status(201).json(created)

    } catch (err) {

        if (fotoBaru) await deleteStoredPhoto(fotoBaru)

        return sendServerError(res, err, 'CREATE NOO')

    }

}

// ======================
// GET ALL NOO
// ======================

exports.getAll =
async (req, res) => {

    try {

        // FIELD_ROLES (pengaju NOO lewat POST /noo) dan PLAN_WRITER_ROLES
        // (supervisor ke atas) TIDAK BERIRISAN -- tanpa cabang ini, pengaju
        // tidak akan pernah bisa memantau status pengajuannya sendiri lewat
        // endpoint mana pun (ditemukan saat mendesain layar status NOO di
        // mobile). FIELD_ROLES cuma boleh lihat MILIKNYA SENDIRI, bukan
        // subtree -- subtree tidak relevan buat role ini sama sekali.
        const adalahPengaju = FIELD_ROLES.includes(req.user.role)

        if (!PLAN_WRITER_ROLES.includes(req.user.role) && !adalahPengaju) {
            return sendError(
                res,
                403,
                'Hanya supervisor ke atas yang boleh melihat antrean New Outlet Order.'
            )
        }

        const where = {
            // NOT_SYNCED bukan baris NOO (lihat Global Constraints Task 5)
            // -- customer biasa yang tidak pernah diajukan lewat NOO tidak
            // boleh ikut nongol di antrean ini.
            sap_sync_status: { [Op.ne]: 'NOT_SYNCED' },
        }

        if (adalahPengaju) {
            where.noo_submitted_by = req.user.id
        } else {
            const ids = await resolveSubordinateUserIds(req.user)
            Object.assign(where, ownerWhere(ids, 'noo_submitted_by'))
        }

        if (req.query.status !== undefined) {

            if (!NOO_SAP_SYNC_STATUSES.includes(req.query.status)) {
                return sendError(
                    res,
                    400,
                    'status tidak valid.'
                )
            }

            where.sap_sync_status = req.query.status

        }

        // Final review #5: endpoint NOO sendiri BOLEH lihat nik/npwp_*/
        // credit_line/debt_line (gerbang akses di atas sudah membatasi
        // submitter/subtree) -- defaultScope Customer MEMBUANG kolom ini
        // di endpoint lain, jadi di sini diambil balik eksplisit.
        const data = await Customer.scope('withNooSensitiveFields').findAll({
            where,
            include: NOO_RELATIONS,
            order: [['noo_submitted_at', 'DESC']],
        })

        await resolveNooPhotos(data)

        // Sequelize DECIMAL (mysql2) balik sebagai string dari DB -- sama
        // persis isu yang sudah dibenerin di buildBusinessPartnerPayload
        // (final review #3), dipaksa number di sini juga supaya konsumen
        // (mobile/web) tidak menerima "500000.00" sebagai string.
        data.forEach((c) => {
            c.credit_line = Number(c.credit_line)
            c.debt_line = Number(c.debt_line)
        })

        res.json(data)

    } catch (err) {

        return sendServerError(res, err, 'GET ALL NOO')

    }

}

// ======================
// GET NOO BY ID
// ======================

exports.getById =
async (req, res) => {

    try {

        // Lihat komentar yang sama di exports.getAll -- FIELD_ROLES boleh
        // lihat baris ini HANYA kalau dia sendiri pengajunya.
        const adalahPengaju = FIELD_ROLES.includes(req.user.role)

        if (!PLAN_WRITER_ROLES.includes(req.user.role) && !adalahPengaju) {
            return sendError(
                res,
                403,
                'Hanya supervisor ke atas yang boleh melihat New Outlet Order.'
            )
        }

        // Final review #5: lihat komentar yang sama di exports.getAll.
        const customer = await Customer.scope('withNooSensitiveFields').findByPk(req.params.id, { include: NOO_RELATIONS })

        // NOT_SYNCED bukan baris NOO (lihat Global Constraints Task 5) --
        // diperlakukan sebagai tidak ditemukan, bukan baris NOO biasa.
        if (!customer || customer.sap_sync_status === 'NOT_SYNCED') {
            return sendError(
                res,
                404,
                'New Outlet Order tidak ditemukan.'
            )
        }

        if (adalahPengaju) {

            if (customer.noo_submitted_by !== req.user.id) {
                return sendError(res, 403, 'Data ini di luar jangkauan Anda.')
            }

        } else {

            const ids = await resolveSubordinateUserIds(req.user)

            const gerbang = assertWithinSubtree(ids, customer.noo_submitted_by)

            if (gerbang) {
                return sendError(res, gerbang.status, gerbang.message)
            }

        }

        await resolveNooPhotos([customer])

        // Lihat komentar yang sama di exports.getAll.
        customer.credit_line = Number(customer.credit_line)
        customer.debt_line = Number(customer.debt_line)

        // catatSyncLog sudah menulis alasan gagal (sap_message) tiap
        // attempt ke noo_sync_logs, tapi selama ini cuma dipakai internal
        // (bacaRiwayatSync) -- tidak pernah diekspos ke klien. Web/mobile
        // menampilkan "gagal" tanpa alasan sama sekali. Hanya SYNC_FAILED
        // yang punya pesan berguna (DRY_RUN bukan kegagalan, tidak ada
        // hasil.error buat dicatat -- lihat jalankanSinkronKeSap).
        let sap_sync_message = null

        if (customer.sap_sync_status === 'SYNC_FAILED') {

            const logTerakhir = await NooSyncLog.findOne({
                where: { customer_id: customer.id },
                order: [['attempt_number', 'DESC'], ['id', 'DESC']],
            })

            sap_sync_message = logTerakhir?.sap_message ?? null

        }

        res.json({ ...customer.toJSON(), sap_sync_message })

    } catch (err) {

        return sendServerError(res, err, 'GET NOO BY ID')

    }

}

// ======================
// DECIDE (APPROVE / REJECT) + RETRY SYNC -- sinkron ke SAP BusinessPartner
// ======================

/**
 * Status NOO yang boleh diajukan retry sinkron ulang.
 */
const RETRYABLE_SAP_SYNC_STATUSES = ['SYNC_FAILED', 'DRY_RUN']

/**
 * Umur minimum SYNCING sebelum dianggap yatim. Satu request paling lama
 * ~75 detik di gateway (3 POST + 2 GET x 15 detik); 10 menit memberi
 * kelonggaran besar supaya sinkron yang MASIH berjalan tidak pernah
 * direbut -- itu akan mengirim dua POST untuk outlet yang sama.
 */
const BATAS_SYNCING_BASI_MS = 10 * 60 * 1000

/**
 * SYNCING yang ditinggal mati prosesnya (mis. `pm2 restart` saat deploy di
 * tengah panggilan gateway). Tanpa ini baris itu hanya bisa dipulihkan lewat
 * SQL manual. Dipilih berbasis umur, bukan disapu saat startup: sapuan
 * startup salah begitu ada dua proses backend pada database yang sama.
 *
 * Tanpa waktu mulai umurnya tidak diketahui -> dianggap masih berjalan.
 *
 * @param {{sap_sync_status:string, noo_sync_started_at:Date|null}} customer
 * @returns {boolean}
 */
const syncingSudahBasi = (customer) =>
    customer.sap_sync_status === 'SYNCING' &&
    customer.noo_sync_started_at != null &&
    Date.now() - new Date(customer.noo_sync_started_at).getTime() > BATAS_SYNCING_BASI_MS

/**
 * Idempotency-Key yang dikirim ke gateway SAP, format PERSIS
 * `noo-{customerId}-attempt-{attempt}` -- `attempt` adalah nilai
 * `noo_sync_attempts` SETELAH increment, bukan sebelum. Gateway
 * mengandalkan string ini untuk menolak duplikat permintaan yang sama,
 * jadi dua attempt (misal percobaan ulang setelah collision card_code)
 * WAJIB menghasilkan key yang berbeda.
 *
 * @param {number|string} customerId
 * @param {number} attempt
 * @returns {string}
 */
const buildIdempotencyKey = (customerId, attempt) =>
    `noo-${customerId}-attempt-${attempt}`

// Brief Task 5, Step 1 -- kode persis dari brief, TIDAK diinterpretasikan
// ulang: nilai-nilai ini (mis. '1130100-000-000' buat JAKARTA) adalah
// nilai bisnis persis dari spec, bukan sesuatu yang boleh "diperbaiki".
const ARACCOUNT_BY_BRANCH = {
  JAKARTA: '1130100-000-000',
  BANDUNG: '1130200-000-000',
}

const SUB_GROUP_LABELS = {
  RITEL: 'Ritel',
  GROSIR: 'Grosir',
  N_USER: 'N User',
  NKA: 'NKA',
  LKA: 'LKA',
}

const arAccountForBranch = (branch) => ARACCOUNT_BY_BRANCH[branch] ?? null

// Ground truth dari pemilik SAP (2026-12-29): U_IDU_JenisCustomer cuma
// boleh kode "01" Badan Usaha / "02" Perorangan -- teks penuh ditolak
// SAP ("Value too long").
const jenisCustomerForPkp = (pkpStatus) =>
  pkpStatus === 'PKP' ? '01' : '02'

// Ground truth dari pemilik SAP (2026-12-29): U_PKP isinya "PKP" / "Non
// PKP" (spasi, tanpa underscore) -- beda dari enum pkp_status kita.
const pkpLabelForSap = (pkpStatus) =>
  pkpStatus === 'PKP' ? 'PKP' : 'Non PKP'

// npwpNumber null/empty -> '000000'; present -> npwpNumber + '000000'
const idtkuFor = (npwpNumber) => `${npwpNumber || ''}000000`

/**
 * Bentuk body `POST /sap/business-partners`, MURNI -- tidak menyentuh
 * database sama sekali. Dites langsung tanpa DB di
 * tests/unit/noo.controller.test.js.
 *
 * shipTo/billTo TIDAK PERNAH dikirim -- ground truth dari panggilan
 * nyata ke gateway SAP sungguhan (2026-12-29): create menolak keduanya
 * total ("tidak diizinkan"), beda dari asumsi desain awal (optional
 * berdasar shape GET, belum pernah dites pakai body lengkap).
 *
 * phone/npwp/priceList: key-nya DIHILANGKAN SAMA SEKALI kalau nilainya
 * null/undefined, bukan dikirim sebagai null -- gateway (ground truth
 * sama) menolak null pada field yang opsional-tapi-bertipe ("harus
 * berupa teks"/"harus berupa angka"). Opsional di validator gateway ini
 * berarti boleh tidak dikirim, bukan boleh null.
 *
 * @param {{card_code:string,name:string,address:string,phone:string}} customer
 * @param {{channel:object, area:object, customerGroup:object, submitter:object, paymentTerms:object}} refs
 * @returns {object}
 */
const buildBusinessPartnerPayload = (customer, { channel, area, customerGroup, submitter, paymentTerms }) => {

    const payload = {
        cardCode: customer.card_code,
        name: customer.name,
        groupCode: channel.sap_group_code,
        // Final review (ground truth dari openapi.json gateway SAP sungguhan,
        // lihat percakapan 2026-12-29): body top-level gateway ini camelCase,
        // BUKAN PascalCase -- ListNum/CreditLine/DebtLine lama SALAH nama
        // field. GroupNum/payment-terms TIDAK ADA field-nya sama sekali di
        // schema gateway ini (bukan salah nama, gateway-nya memang belum
        // mendukung) -- payment_terms.group_num sengaja TIDAK dikirim ke
        // SAP sampai gateway punya field untuk itu (lihat resolveSapRefs).
        // DECIMAL dibaca balik sebagai string oleh mysql2/Sequelize (mis.
        // setelah retry re-fetch baris dari DB) -- Number(...) sama pola
        // dengan payroll.controller.js:113.
        creditLimit: Number(customer.credit_line),
        commitmentLimit: Number(customer.debt_line),
        arAccount: arAccountForBranch(customer.branch),
        udf: {
            U_IDU_CC_CHANNEL: channel.code,
            U_IDU_CC_GRPCUST: customerGroup.code,
            U_IDU_CC_SALESMAN: submitter.sap_slpcode,
            U_IDU_AREA: area.code,
            U_Branch: customer.branch,
            U_Sub_Group1: SUB_GROUP_LABELS[customer.sub_group],
            U_Kelurahan: customer.kelurahan,
            U_Kecamatan: customer.kecamatan,
            U_Kabupaten: customer.kabupaten,
            U_PKP: pkpLabelForSap(customer.pkp_status),
            U_IDU_NIK: customer.nik,
            U_IDU_NamaNPWP: customer.npwp_nama,
            U_IDU_AlmtNPWP: customer.npwp_alamat,
            U_IDU_JenisCustomer: jenisCustomerForPkp(customer.pkp_status),
            U_IDU_IDTKU: idtkuFor(customer.npwp_number),
            U_Rayon: area.rayon,
            U_Wilayah: area.wilayah,
        },
    }

    if (customer.phone != null) payload.phone = customer.phone
    if (channel.list_num != null) payload.priceList = channel.list_num
    if (customer.npwp_number != null) payload.npwp = customer.npwp_number

    return payload

}

/**
 * Menulis 1 baris NooSyncLog untuk SATU hasil panggilan gateway --
 * sukses, gagal (hasil.ok === false), ATAUPUN throw (SapGatewayError
 * jaringan/timeout). Dipanggil persis sekali per percobaan di dalam
 * jalankanSinkronKeSap, termasuk tiap percobaan ulang akibat collision
 * card_code -- jadi riwayat lengkap tiap attempt tetap tercatat.
 *
 * TIDAK PERNAH melempar (Critical 2 review) -- gagal mencatat log (mis.
 * `sap_code`/`gateway_request_id` kepanjangan buat kolomnya, DB lagi
 * bermasalah) BUKAN alasan buat gagal menginterpretasikan hasil gateway
 * yang SUDAH TERJADI. Gagal di sini cuma di-console.error, panggilan
 * dianggap tetap lanjut seperti biasa dengan baris log yang hilang.
 *
 * @param {object} params
 */
const catatSyncLog = async ({ customerId, attempt, payload, hasil, errJaringan }) => {

    try {

        await NooSyncLog.create({
            customer_id: customerId,
            attempt_number: attempt,
            request_payload: payload,
            response_status: hasil ? hasil.status : null,
            // Dry-run ditandai eksplisit: status 2xx-nya sama dengan sukses
            // sungguhan, dan mungkinSampaiSap harus bisa membedakannya.
            response_body: hasil?.dryRun
                ? { dryRun: true, payload: hasil.data }
                : (hasil?.data ?? hasil?.error ?? null),
            sap_code: hasil?.error?.sap?.code ?? hasil?.error?.code ?? null,
            sap_message:
                hasil?.error?.sap?.message ??
                hasil?.error?.message ??
                (errJaringan ? errJaringan.message : null),
            gateway_request_id: hasil?.requestId ?? null,
            created_at: new Date(),
        })

    } catch (err) {

        console.error('[NOO SYNC LOG] gagal menulis log (diabaikan, tidak memblokir hasil sinkron)', err)

    }

}

/**
 * Status HTTP yang PASTI berarti attempt itu tidak membuat BusinessPartner.
 * Selain ini (5xx, 408, 409, tanpa respons, 2xx bukan dry-run) dianggap
 * mungkin sampai SAP.
 */
const STATUS_PASTI_DITOLAK = [400, 401, 403, 404, 422, 429]

/**
 * Kolom JSON dibaca sebagai objek di MySQL tapi bisa berupa string di
 * MariaDB (JSON = LONGTEXT). Yang tidak bisa diurai dianggap tidak ada.
 */
const bacaKolomJson = (nilai) => {

    if (typeof nilai !== 'string') {
        return nilai ?? null
    }

    try {
        return JSON.parse(nilai)
    } catch {
        return null
    }

}

/**
 * Apakah attempt pada baris log ini MUNGKIN sudah membuat BusinessPartner di
 * SAP? `false` hanya untuk penolakan pasti dan dry-run.
 *
 * @param {{response_status:number|null, response_body:any}} log
 * @returns {boolean}
 */
const mungkinSampaiSap = (log) => {

    if (STATUS_PASTI_DITOLAK.includes(log.response_status)) {
        return false
    }

    return bacaKolomJson(log.response_body)?.dryRun !== true

}

/**
 * Riwayat attempt dari request-request SEBELUMNYA, sebagai bukti apakah NOO
 * ini sendiri yang mungkin membuat sebuah CardCode di SAP. Attempt di dalam
 * request yang sedang berjalan tidak perlu ikut: loop hanya berlanjut
 * setelah 422, jadi semuanya penolakan pasti.
 *
 * Penulisan log best-effort (catatSyncLog) dan proses bisa mati sebelum
 * log ditulis, jadi nomor attempt yang tidak punya log dilaporkan sebagai
 * `adaLogHilang` -- itu "tidak tahu", bukan "tidak pernah terjadi".
 *
 * @param {number} customerId
 * @param {number} attemptAwal attempt pertama milik request ini
 * @returns {Promise<{payloadMungkinSampai:object[], adaLogHilang:boolean}>}
 */
const bacaRiwayatSync = async (customerId, attemptAwal) => {

    if (attemptAwal <= 1) {
        return { payloadMungkinSampai: [], adaLogHilang: false }
    }

    let logs = []

    try {

        logs = await NooSyncLog.findAll({
            where: {
                customer_id: customerId,
                attempt_number: { [Op.lt]: attemptAwal },
            },
        })

    } catch (err) {

        // Semua attempt jadi "log hilang" di bawah -> tidak pernah bump.
        console.error('[NOO SYNC LOG] gagal membaca riwayat', err)

    }

    const tercatat = new Set()
    const payloadMungkinSampai = []

    for (const log of logs) {

        const payload = bacaKolomJson(log.request_payload)

        // Tanpa cardCode, attempt ini tidak bisa dipasangkan ke kode mana
        // pun -- sama saja dengan tidak tercatat.
        if (!payload?.cardCode) {
            continue
        }

        tercatat.add(log.attempt_number)

        if (mungkinSampaiSap(log)) {
            payloadMungkinSampai.push(payload)
        }

    }

    let adaLogHilang = false

    for (let n = 1; n < attemptAwal; n++) {
        if (!tercatat.has(n)) adaLogHilang = true
    }

    return { payloadMungkinSampai, adaLogHilang }

}

/** Kosong/spasi doang = TIDAK ADA data, sama seperti null. */
const teksRapi = (s) => String(s ?? '').trim().toUpperCase()

const hanyaDigit = (s) => String(s ?? '').replace(/\D/g, '')

/**
 * Membandingkan BusinessPartner di SAP dengan satu payload POST kita:
 *  - `'FOREIGN'` -- salesman ATAU nama terisi di kedua sisi dan beda.
 *  - `'OWN'`     -- salesman DAN nama terisi di kedua sisi dan cocok.
 *    Dengan `wajibKontak`, telepon (atau alamat kalau telepon tidak bisa
 *    dibandingkan) juga harus cocok.
 *  - `'UNKNOWN'` -- selain itu. Telepon/alamat yang beda TIDAK pernah jadi
 *    bukti FOREIGN.
 *
 * @param {object} bp data dari getBusinessPartner
 * @param {object} payload hasil buildBusinessPartnerPayload
 * @param {{wajibKontak:boolean}} opsi
 * @returns {'OWN'|'FOREIGN'|'UNKNOWN'}
 */
const bandingkanBpDenganPayload = (bp, payload, { wajibKontak }) => {

    // true = cocok, false = beda, null = tidak bisa dibandingkan.
    const cocok = (a, b) => (a && b ? a === b : null)

    const salesman = cocok(
        teksRapi(bp.udf?.U_IDU_CC_SALESMAN),
        teksRapi(payload.udf?.U_IDU_CC_SALESMAN)
    )
    const nama = cocok(teksRapi(bp.name), teksRapi(payload.name))

    if (salesman === false || nama === false) {
        return 'FOREIGN'
    }

    if (!salesman || !nama) {
        return 'UNKNOWN'
    }

    if (!wajibKontak) {
        return 'OWN'
    }

    const kontak =
        cocok(hanyaDigit(bp.phone), hanyaDigit(payload.phone)) ??
        cocok(teksRapi(bp.shipTo?.[0]?.street), teksRapi(payload.shipTo?.[0]?.street))

    return kontak ? 'OWN' : 'UNKNOWN'

}

/**
 * Apakah BusinessPartner `bp` yang sudah memegang CardCode kita di SAP
 * dibuat oleh NOO ini sendiri (attempt sebelumnya sukses di SAP tapi
 * responsnya tidak pernah sampai)? Salah menjawab FOREIGN berarti bump ke
 * kode baru dan BusinessPartner DOBEL -- Anti-Goal spec.
 *
 * Dibandingkan dengan payload yang BENAR-BENAR DIKIRIM waktu itu
 * (noo_sync_logs), bukan data customer sekarang: nama/telepon/alamat dan
 * sap_slpcode submitter bisa diedit selagi baris SYNC_FAILED, dan BP di SAP
 * tetap memuat data lama.
 *
 * Attempt tak pasti yang tercatat untuk CardCode ini sudah jadi bukti kuat,
 * jadi salesman+nama cocok cukup buat OWN (telepon/alamat opsional di NOO).
 * Kalau ada attempt tanpa log, isi yang terkirim tidak diketahui: payload
 * sekarang boleh membuktikan OWN dengan syarat ketat, tapi perbedaan TIDAK
 * PERNAH dibaca FOREIGN.
 *
 * @param {object} bp data dari getBusinessPartner
 * @param {{payloadMungkinSampai:object[], adaLogHilang:boolean}} bukti sudah disaring untuk CardCode ini
 * @param {object} payloadSekarang
 * @returns {'OWN'|'FOREIGN'|'UNKNOWN'}
 */
const kemungkinanMilikSendiri = (bp, bukti, payloadSekarang) => {

    const hasil = bukti.payloadMungkinSampai.map(
        (payload) => bandingkanBpDenganPayload(bp, payload, { wajibKontak: false })
    )

    if (hasil.includes('OWN')) {
        return 'OWN'
    }

    if (bukti.adaLogHilang) {
        return bandingkanBpDenganPayload(bp, payloadSekarang, { wajibKontak: true }) === 'OWN'
            ? 'OWN'
            : 'UNKNOWN'
    }

    // Harus beda dari SEMUA payload yang mungkin sampai, bukan salah satu.
    return hasil.length > 0 && hasil.every((h) => h === 'FOREIGN')
        ? 'FOREIGN'
        : 'UNKNOWN'

}

/**
 * Best-effort: isi shipTo/billTo (street) SETELAH BusinessPartner
 * berhasil dibuat/dikonfirmasi SYNCED -- ground truth gateway SAP
 * sungguhan (2026-12-29): POST create menolak TOTAL shipTo/billTo,
 * satu-satunya jalur gateway terima alamat adalah PATCH `addresses`
 * (lihat updateBusinessPartnerAddresses).
 *
 * TIDAK PERNAH menggagalkan sinkron BP utama -- BP-nya sendiri SUDAH
 * tersimpan di SAP (finalStatus sudah SYNCED) sebelum fungsi ini
 * dipanggil, alamat cuma pelengkap. PATCH ini insert-once per tipe per
 * BP (ground truth: percobaan kedua ke BP yang sama SELALU ditolak
 * "already exists", ODBC -2035) -- kegagalan itu DIANGGAP SUKSES
 * (alamatnya memang sudah ada dari attempt sebelumnya). Kegagalan lain
 * (jaringan, validasi lain) cuma dicatat console.error supaya admin
 * bisa tindak lanjut manual, tidak pernah throw.
 *
 * @param {string} cardCode
 * @param {string|null} alamat customer.address
 * @param {{clientUser?:string, clientRef?:string}} opts
 */
const aturAlamatBisnisPartner = async (cardCode, alamat, { clientUser, clientRef } = {}) => {

    if (!alamat) return

    try {

        const hasil = await updateBusinessPartnerAddresses(cardCode, alamat, { clientUser, clientRef })

        if (hasil.ok) return

        const pesan = hasil.error?.sap?.message || hasil.error?.message || ''

        if (hasil.status === 422 && /exists?/i.test(pesan)) return

        console.error(`NOO SAP ADDRESS gagal (cardCode=${cardCode}):`, pesan)

    } catch (err) {

        console.error(`NOO SAP ADDRESS error (cardCode=${cardCode}):`, err.message)

    }

}

/**
 * HEURISTIK COLLISION CARD_CODE -- BELUM DIVALIDASI lawan pesan error SAP
 * asli (lihat spec "What's left to the builder"). Asumsi sementara: 422
 * dengan pesan "exists"/"sudah ada"/"duplicate". Bentuk negatifnya ("Sales
 * employee does not exist") adalah error mapping, bukan collision, jadi
 * dibuang dulu sebelum dicocokkan. Kalau asumsinya salah, baris jatuh ke
 * SYNC_FAILED biasa -- gagalnya AMAN, cuma kurang otomatis.
 *
 * @param {number} status
 * @param {string} pesan
 * @returns {boolean}
 */
const kemungkinanCollisionCardCode = (status, pesan) =>
    status === 422 &&
    /\bexists?\b|sudah ada|duplicate/i.test(
        pesan.replace(/(?:not|n['\u2019]t|never|no longer)\s+(?:yet\s+)?exists?\b/gi, '')
    )

/**
 * Badan "panggil gateway dan interpretasikan hasilnya", DIPAKAI BERSAMA
 * oleh exports.decide (jalur APPROVE) dan exports.retrySync -- bukan
 * disalin dua kali (lihat brief Step 7). TIDAK membuka transaksi apa
 * pun di sini: baris customer SUDAH di-set ke 'SYNCING' dan lock-nya
 * SUDAH dilepas oleh transaksi pertama milik pemanggil SEBELUM fungsi
 * ini dipanggil -- sesuai spec, supaya panggilan HTTP yang bisa
 * berdetik-detik ke gateway tidak menahan koneksi pool lewat transaksi
 * terbuka.
 *
 * Mengembalikan deskripsi hasil akhir (TIDAK menulis apa pun ke tabel
 * customers) -- penulisan status akhir adalah tanggung jawab transaksi
 * KEDUA milik pemanggil, supaya pemanggil bisa re-cek
 * `sap_sync_status === 'SYNCING'` tepat sebelum menulis.
 *
 * @param {object} customer instance Customer (sudah SYNCING)
 * @param {{channel:object, area:object, customerGroup:object, submitter:object}} refs
 * @param {number} attemptAwal noo_sync_attempts SETELAH increment pertama
 * @param {{id:number}} aktor req.user -- dikirim sebagai X-Client-User
 * @returns {Promise<{finalStatus:'SYNCED'|'DRY_RUN'|'SYNC_FAILED', cardCode:string, attempt:number, errorMessage?:string, requestId?:string|null}>}
 */
const jalankanSinkronKeSap = async (customer, refs, attemptAwal, aktor) => {

    let attempt = attemptAwal
    let cardCode = customer.card_code

    // Dihitung per request, TERPISAH dari `attempt` (noo_sync_attempts):
    // yang itu pencacah seumur hidup baris untuk Idempotency-Key dan tidak
    // pernah reset, jadi memakainya sebagai batas bump membuat baris yang
    // sudah beberapa kali di-retry tidak akan pernah bisa bump lagi.
    let jumlahPost = 0

    // Dibaca sekali, hanya kalau memang ada collision.
    let riwayat = null

    // Nomor urut TERTINGGI yang sudah dicoba request ini, supaya kandidat
    // yang baru saja tertabrak tidak diulang.
    let suffixTertinggiDicoba = 0

    /**
     * Mencari kandidat card_code BERIKUTNYA yang tersedia secara LOKAL
     * (tidak dipegang baris customer lain) dan menulisnya ke DB bersama
     * `noo_sync_attempts`. Mulai dari nomor tertinggi yang ada di tabel
     * (baris ini sendiri termasuk di dalamnya); MAX_CODE_ATTEMPTS percobaan
     * hanya untuk balapan dengan request lain.
     *
     * SequelizeUniqueConstraintError TIDAK BOLEH propagate ke luar
     * jalankanSinkronKeSap (Critical 1 review).
     *
     * @param {number} attemptBaru
     * @returns {Promise<string|null>} cardCode baru yang BERHASIL ditulis, atau null kalau semua percobaan tertabrak index unik lokal.
     */
    const bumpKeKandidatBerikutnya = async (attemptBaru) => {

        const sumber = { channelCode: refs.channel.code, areaCode: refs.area.code }
        const prefix = cardCodePrefix(sumber)

        // Dari kode baris ini sendiri juga, bukan hanya hasil query --
        // kandidat baru tidak boleh pernah mundur ke nomor yang baru
        // ditolak. Prefix-nya bisa beda kalau nama outlet diedit sejak
        // diajukan; melompati beberapa nomor tidak merugikan.
        const [ekor] = String(cardCode ?? '').match(/\d+$/) || []

        suffixTertinggiDicoba = Math.max(suffixTertinggiDicoba, Number(ekor || 0))

        for (let percobaanLokal = 0; percobaanLokal < MAX_CODE_ATTEMPTS; percobaanLokal++) {

            const suffixTertinggi = Math.max(
                suffixTertinggiDicoba,
                await suffixCardCodeTertinggi(prefix)
            )

            // 0-based: attempt N -> urutan N+1.
            const kandidat = generateCandidateCardCode({ ...sumber, attempt: suffixTertinggi })

            suffixTertinggiDicoba = suffixTertinggi + 1

            try {

                // Update non-transaksional, SENGAJA: baris ini sudah
                // 'SYNCING' (dijaga oleh transaksi pertama pemanggil),
                // jadi tidak ada request lain yang lolos pemeriksaan
                // status untuk ikut menyentuhnya -- row-lock di sini
                // hanya menambah round-trip tanpa mengubah keamanan
                // konkurensinya.
                await Customer.update(
                    { noo_sync_attempts: attemptBaru, card_code: kandidat },
                    { where: { id: customer.id } }
                )

                return kandidat

            } catch (err) {

                if (err?.name !== 'SequelizeUniqueConstraintError') {
                    throw err
                }

                // Direbut baris customer LAIN di antara baca dan tulis --
                // lanjut ke nomor berikutnya.

            }

        }

        return null

    }

    for (;;) {

        const payloadCustomer = {
            card_code: cardCode,
            name: customer.name,
            address: customer.address,
            phone: customer.phone,
            branch: customer.branch,
            sub_group: customer.sub_group,
            kelurahan: customer.kelurahan,
            kecamatan: customer.kecamatan,
            kabupaten: customer.kabupaten,
            pkp_status: customer.pkp_status,
            nik: customer.nik,
            npwp_number: customer.npwp_number,
            npwp_nama: customer.npwp_nama,
            npwp_alamat: customer.npwp_alamat,
            credit_line: customer.credit_line,
            debt_line: customer.debt_line,
        }

        const payload = buildBusinessPartnerPayload(payloadCustomer, refs)
        const idempotencyKey = buildIdempotencyKey(customer.id, attempt)

        jumlahPost += 1

        let hasil = null
        let errJaringan = null

        try {

            hasil = await createBusinessPartner(payload, {
                idempotencyKey,
                clientUser: String(aktor?.id ?? ''),
                clientRef: `NOO-${customer.id}`,
            })

        } catch (err) {

            // sapGateway.service.js HANYA throw SapGatewayError untuk
            // kegagalan jaringan/timeout sungguhan (lihat kontrak di
            // berkas itu) -- error lain (business/HTTP) datang sebagai
            // {ok:false,...}, bukan throw. Error non-SapGatewayError di
            // sini adalah bug, bukan kegagalan gateway, jadi dilempar
            // lagi supaya ketahuan sebagai 500, bukan disamarkan jadi
            // SYNC_FAILED.
            if (!(err instanceof SapGatewayError)) {
                throw err
            }

            errJaringan = err

        }

        await catatSyncLog({
            customerId: customer.id,
            attempt,
            payload,
            hasil,
            errJaringan,
        })

        if (errJaringan) {

            // Timeout/koneksi gagal -> SYNC_FAILED (retryable lewat
            // retry-sync), BUKAN dibiarkan menggantung di SYNCING --
            // lihat Review Focus #5.
            return {
                finalStatus: 'SYNC_FAILED',
                cardCode,
                attempt,
                errorMessage: errJaringan.message,
                requestId: null,
            }

        }

        if (hasil.ok && !hasil.dryRun) {

            return {
                finalStatus: 'SYNCED',
                cardCode: hasil.data?.cardCode || cardCode,
                attempt,
                requestId: hasil.requestId,
            }

        }

        if (hasil.ok && hasil.dryRun) {

            // dryRun TIDAK PERNAH jadi SYNCED -- lihat Review Focus #3.
            return {
                finalStatus: 'DRY_RUN',
                cardCode,
                attempt,
                requestId: hasil.requestId,
            }

        }

        // hasil.ok === false dari sini ke bawah.
        const pesanError = hasil.error?.sap?.message || hasil.error?.message || ''

        if (kemungkinanCollisionCardCode(hasil.status, pesanError)) {

            // Important 1 review (Anti-Goal spec: "klik dobel atau retry
            // jaringan TIDAK BOLEH bikin BusinessPartner dobel di SAP"):
            // SEBELUM memperlakukan ini sebagai collision genuine yang
            // perlu bump ke CardCode baru, cek dulu apakah BP yang SAP
            // bilang "sudah ada" itu justru milik NOO ini SENDIRI dari
            // attempt sebelumnya (client timeout padahal SAP-nya sukses).
            //
            // TIDAK digate oleh batas bump: ini pemeriksaan fakta yang bisa
            // menyelesaikan baris jadi SYNCED di percobaan mana pun.
            riwayat ??= await bacaRiwayatSync(customer.id, attemptAwal)

            const bukti = {
                payloadMungkinSampai: riwayat.payloadMungkinSampai.filter(
                    (p) => p.cardCode === cardCode
                ),
                adaLogHilang: riwayat.adaLogHilang,
            }

            // Semua attempt sebelumnya tercatat dan tidak satu pun untuk
            // CardCode ini yang mungkin sampai SAP -> BP itu mustahil
            // buatan NOO ini, tidak perlu ditanyakan ke SAP. Attempt
            // pertama selalu masuk sini.
            const mustahilMilikSendiri =
                bukti.payloadMungkinSampai.length === 0 && !bukti.adaLogHilang

            let bpCheck = null
            let bpCheckError = null

            if (!mustahilMilikSendiri) {

                try {

                    bpCheck = await getBusinessPartner(cardCode)

                } catch (err) {

                    if (!(err instanceof SapGatewayError)) {
                        throw err
                    }

                    bpCheckError = err

                }

            }

            const statusKepemilikan =
                (!bpCheckError && bpCheck?.ok && bpCheck.data)
                    ? kemungkinanMilikSendiri(bpCheck.data, bukti, payload)
                    : null

            if (statusKepemilikan === 'OWN') {

                return {
                    finalStatus: 'SYNCED',
                    cardCode,
                    attempt,
                    requestId: hasil.requestId,
                }

            }

            // "Aman di-bump" HANYA kalau ada BUKTI POSITIF CardCode ini
            // BUKAN milik NOO ini sendiri -- bukan sekadar "gagal
            // dikonfirmasi OWN":
            //  - riwayat membuktikan mustahil (lihat di atas), ATAU
            //  - GET EKSPLISIT bilang TIDAK ADA (404 -- dicek lewat
            //    `status`, karena non-2xx APA PUN masuk {ok:false}), ATAU
            //  - BP-nya terbukti 'FOREIGN'.
            // SETIAP hasil lain (gagal jaringan verifikasi, {ok:false}
            // dengan status SELAIN 404, ATAU 'UNKNOWN') berhenti di
            // SYNC_FAILED, tidak ditebak.
            const terbuktiBukanMilikSendiri =
                mustahilMilikSendiri ||
                (!bpCheckError && !!bpCheck && !bpCheck.ok && bpCheck.status === 404) ||
                statusKepemilikan === 'FOREIGN'

            if (terbuktiBukanMilikSendiri && jumlahPost < MAX_CODE_ATTEMPTS) {

                const kandidatBaru = await bumpKeKandidatBerikutnya(attempt + 1)

                if (kandidatBaru === null) {

                    // Budget kandidat lokal (MAX_CODE_ATTEMPTS percobaan)
                    // habis karena tertabrak index unik lokal berkali-kali
                    // -- menyerah, retryable manual lewat retry-sync.
                    return {
                        finalStatus: 'SYNC_FAILED',
                        cardCode,
                        attempt,
                        errorMessage:
                            'Tidak ada kandidat CardCode baru yang tersedia (semua tertabrak index unik lokal) setelah beberapa percobaan.',
                        requestId: hasil.requestId,
                        httpStatus: hasil.status,
                    }

                }

                // Baru dinaikkan setelah kandidatnya benar-benar tertulis:
                // nomor attempt yang tidak pernah di-POST tidak akan punya
                // log, dan bacaRiwayatSync membacanya sebagai log hilang.
                attempt += 1
                cardCode = kandidatBaru

                continue

            }

            if (bpCheckError) {

                // Tidak bisa dipastikan sama sekali (gagal jaringan saat
                // verifikasi) -- TIDAK menebak ke arah mana pun. Bump ke
                // CardCode baru di sini BERISIKO bikin BP dobel kalau
                // ternyata collision ini memang punya sendiri; mengaku
                // SYNCED tanpa bukti juga berisiko salah. Berhenti,
                // SYNC_FAILED, bisa diulang lewat retry-sync setelah
                // jaringan pulih.
                return {
                    finalStatus: 'SYNC_FAILED',
                    cardCode,
                    attempt,
                    errorMessage:
                        `Gagal memverifikasi apakah CardCode ${cardCode} sudah ada di SAP karena BP ini sendiri sebelum menganggapnya collision baru (mencegah BusinessPartner dobel): ${bpCheckError.message}`,
                    requestId: null,
                }

            }

            if (!terbuktiBukanMilikSendiri) {

                // Dua kemungkinan di sini, keduanya TIDAK aman di-bump
                // maupun diakui SYNCED:
                //  - bpCheck balas {ok:false} dengan status SELAIN 404
                //    (mis. 429/500/502/503/401/403) -- gateway gagal
                //    menjawab pertanyaan "ini punya siapa", bukan menjawab
                //    "tidak ada".
                //  - bpCheck balas data BP sungguhan TAPI
                //    kemungkinanMilikSendiri mengembalikan 'UNKNOWN' -- ada
                //    attempt tanpa log yang datanya tidak cocok penuh, ATAU
                //    respons BP tidak punya field identitas -- tidak
                //    terbukti milik sendiri, TAPI juga tidak terbukti bukan.
                //    retry-sync saja tidak mengubah jawaban ini; perlu
                //    dicek langsung di SAP.
                // Diam-diam menganggap salah satu dari ini "aman di-bump"
                // adalah PERSIS pelanggaran Anti-Goal yang mau dicegah
                // fungsi ini -- berhenti, SYNC_FAILED.
                return {
                    finalStatus: 'SYNC_FAILED',
                    cardCode,
                    attempt,
                    errorMessage:
                        statusKepemilikan === 'UNKNOWN'
                            ? `Tidak bisa memastikan apakah CardCode ${cardCode} di SAP adalah milik NOO ini sendiri atau outlet lain (data identitas atau riwayat sinkron tidak cukup) -- cek langsung di SAP; dihentikan untuk mencegah BusinessPartner dobel, bukan ditebak.`
                            : `Tidak bisa memastikan status CardCode ${cardCode} di SAP (verifikasi membalas status ${bpCheck?.status ?? 'tidak diketahui'}, bukan "tidak ditemukan") -- dihentikan untuk mencegah BusinessPartner dobel, bukan ditebak.`,
                    requestId: hasil.requestId,
                    httpStatus: hasil.status,
                }

            }

            // terbuktiBukanMilikSendiri true TAPI jatah POST request ini
            // sudah habis -- jatuh ke return generik di bawah. retry-sync
            // berikutnya dapat jatah baru.

        }

        return {
            finalStatus: 'SYNC_FAILED',
            cardCode,
            attempt,
            errorMessage: pesanError || 'Gagal sinkron ke SAP.',
            requestId: hasil.requestId,
            httpStatus: hasil.status,
        }

    }

}

/**
 * Transaksi KEDUA yang sama persis dipakai exports.decide (jalur
 * APPROVE) dan exports.retrySync untuk menulis hasil akhir
 * jalankanSinkronKeSap ke baris customer. Row-lock lagi (BUKAN
 * melanjutkan transaksi pertama yang sudah commit) dan re-cek
 * `sap_sync_status === 'SYNCING'` SEBELUM menulis -- penjaga dari
 * request lain yang entah bagaimana sempat menyentuh baris ini di
 * antara kedua transaksi (lihat Review Focus #1).
 *
 * @param {number} customerId
 * @param {object} channel dipakai untuk sap_group_code saat SYNCED
 * @param {{finalStatus:string, cardCode:string, attempt:number}} hasilSinkron
 * @returns {Promise<{status:number,message:string}|{data:object}>}
 */
const tulisHasilSinkron = (customerId, channel, hasilSinkron) =>

    db.transaction(withShortLockWait(async (t) => {

        // Final review #5: `row` ini yang dibalas ke klien lewat
        // bentukResponseSinkron (data: row) -- endpoint decide/retry-sync
        // sendiri berhak lihat nik/npwp_*/credit_line/debt_line, sama
        // seperti exports.getAll/getById.
        const row = await Customer.scope('withNooSensitiveFields').findByPk(customerId, {
            transaction: t,
            lock: t.LOCK.UPDATE,
        })

        if (!row || row.sap_sync_status !== 'SYNCING') {
            return {
                status: 409,
                message: 'Status NOO berubah di tengah proses sinkron ke SAP.',
            }
        }

        const update = {
            sap_sync_status: hasilSinkron.finalStatus,
            noo_sync_attempts: hasilSinkron.attempt,
            card_code: hasilSinkron.cardCode,
        }

        if (hasilSinkron.finalStatus === 'SYNCED') {
            update.sap_group_code = channel.sap_group_code
        }

        await row.update(update, { transaction: t })

        // Lihat komentar yang sama di exports.getAll.
        row.credit_line = Number(row.credit_line)
        row.debt_line = Number(row.debt_line)

        return { data: row }

    }))

/**
 * Me-resolve channel/area/customerGroup/submitter untuk satu baris NOO
 * dan memeriksa pemetaan SAP wajibnya, DI DALAM transaksi row-lock yang
 * sama -- dipakai bersama oleh exports.decide (APPROVE) dan
 * exports.retrySync supaya pemeriksaan pemetaannya tidak bercabang beda
 * antara dua jalur (lihat Review Focus #4: gagal di sini TIDAK BOLEH
 * mengubah apa pun pada baris customer).
 *
 * @param {object} customer instance Customer (sudah di-lock caller)
 * @param {object} t transaksi Sequelize aktif
 * @returns {Promise<{status:number,message:string}|{refs:object}>}
 */
const resolveSapRefs = async (customer, t) => {

    // paymentTerms.group_num TIDAK dikirim ke SAP (buildBusinessPartnerPayload
    // tidak lagi punya GroupNum) -- openapi.json gateway sungguhan tidak
    // punya field payment-terms sama sekali, jadi disimpan di sini sekadar
    // data admin, nunggu gateway-nya mendukung.
    const [channel, area, customerGroup, submitter, paymentTerms] = await Promise.all([
        Channel.findByPk(customer.channel_id, { transaction: t }),
        Area.findByPk(customer.area_id, { transaction: t }),
        CustomerGroup.findByPk(customer.customer_group_id, { transaction: t }),
        User.findByPk(customer.noo_submitted_by, { transaction: t }),
        PaymentTerms.findByPk(customer.payment_term_id, { transaction: t }),
    ])

    // SEMUA pengecekan di bawah ini SEBELUM increment attempt / ubah
    // status apa pun -- lihat Review Focus #4. Baris customer masih utuh
    // di PENDING_APPROVAL (atau SYNC_FAILED/DRY_RUN untuk retry) kalau
    // salah satu gagal, supaya supervisor bisa langsung ulangi begitu
    // admin membenahi datanya, tanpa data NOO yang hilang/berubah.
    //
    // area/customerGroup TIDAK PERNAH null untuk NOO yang dibuat lewat
    // POST /api/noo (exports.create mewajibkan keduanya ada) -- tapi
    // baris yang id-nya sudah tidak valid lagi (dihapus manual lewat SQL)
    // tetap harus dicek di sini (Critical 2 review): tanpa ini,
    // buildBusinessPartnerPayload melempar TypeError membaca `.code`
    // pada null, SETELAH baris sudah di-set SYNCING oleh transaksi
    // pertama -- jaring pengaman safety-net (lihat prosesSinkronDanRespon)
    // akan menangkapnya juga, tapi gagal DI SINI (sebelum SYNCING sama
    // sekali) jauh lebih bersih buat supervisor: NOO tetap utuh, bukan
    // berakhir SYNC_FAILED yang kesannya gateway yang salah.
    if (!area) {
        return {
            status: 400,
            message: 'area NOO ini tidak ditemukan, hubungi admin',
        }
    }

    if (!customerGroup) {
        return {
            status: 400,
            message: 'customer group NOO ini tidak ditemukan, hubungi admin',
        }
    }

    if (!channel || channel.sap_group_code == null) {
        return {
            status: 400,
            message: 'channel belum dipetakan ke SAP, hubungi admin',
        }
    }

    if (!submitter || submitter.sap_slpcode == null) {
        return {
            status: 400,
            message: 'akun sales belum ada SlpCode SAP, hubungi admin',
        }
    }

    if (!paymentTerms) {
        return {
            status: 400,
            message: 'payment term NOO ini tidak ditemukan, hubungi admin',
        }
    }

    return { refs: { channel, area, customerGroup, submitter, paymentTerms } }

}

/**
 * Response body sukses untuk APPROVE/retry-sync -- menyertakan status
 * sinkron akhir dan (kalau gagal) pesan error gateway + requestId,
 * sesuai brief Step 6: "Response ke klien: status akhir + pesan error
 * gateway (termasuk requestId) kalau gagal."
 *
 * HTTP status TETAP 200: decide/retry-sync-nya sendiri BERHASIL
 * diproses (baris customer valid ditulis) walau hasil sinkron ke SAP-
 * nya gagal -- client membaca sukses/gagalnya dari field `sapSync`,
 * bukan dari HTTP status, supaya tidak rancu dengan 4xx/5xx milik
 * endpoint itu sendiri (role/validasi/lock).
 */
const bentukResponseSinkron = (row, hasilSinkron) => ({
    data: row,
    sapSync: {
        status: hasilSinkron.finalStatus,
        error: hasilSinkron.finalStatus === 'SYNC_FAILED'
            ? (hasilSinkron.errorMessage || 'Gagal sinkron ke SAP.')
            : null,
        requestId: hasilSinkron.requestId ?? null,
    },
})

/**
 * Bagian SETELAH transaksi pertama commit, dipakai BERSAMA oleh
 * exports.decide (jalur APPROVE) dan exports.retrySync: panggil
 * gateway (jalankanSinkronKeSap), tulis hasil akhir (tulisHasilSinkron),
 * lalu balas ke klien.
 *
 * SATU jaring pengaman (try/catch terluar) buat KEDUANYA (Critical 2
 * review) -- apa pun yang gagal di jalur ini (error tak terduga di
 * jalankanSinkronKeSap, lock conflict ATAU error lain non-lock di
 * transaksi kedua, dst) TIDAK BOLEH membiarkan baris tersangkut di
 * SYNCING: retrySync menolak baris SYNCING yang belum basi, jadi
 * tanpa jaring ini baris baru bisa diulang setelah BATAS_SYNCING_BASI_MS.
 * Best-effort, NON-transaksional, DIJAGA WHERE supaya jadi no-op kalau
 * ternyata baris ini sudah diselesaikan request lain di antara saat
 * tulisan ini dan percobaan jaring pengaman.
 *
 * @param {object} res Express response
 * @param {object} customer instance Customer dari transaksi pertama (sudah SYNCING)
 * @param {{channel:object, area:object, customerGroup:object, submitter:object}} refs
 * @param {number} attempt noo_sync_attempts SETELAH increment transaksi pertama
 * @param {{id:number}} aktor req.user
 * @param {string} labelLog context label buat console.error/sendServerError
 */
const prosesSinkronDanRespon = async (res, customer, refs, attempt, aktor, labelLog) => {

    try {

        const hasilSinkron = await jalankanSinkronKeSap(customer, refs, attempt, aktor)

        // Alamat (street) HANYA bisa diisi SETELAH BusinessPartner beneran
        // SYNCED -- jalankanSinkronKeSap sendiri sengaja tidak menyentuh
        // ini, dipanggil sekali di sini (titik bersama exports.decide dan
        // exports.retrySync) supaya tidak dobel di jalankanSinkronKeSap's
        // dua titik SYNCED (create langsung ATAUPUN OWN collision recovery).
        if (hasilSinkron.finalStatus === 'SYNCED') {

            await aturAlamatBisnisPartner(hasilSinkron.cardCode, customer.address, {
                clientUser: String(aktor?.id ?? ''),
                clientRef: `NOO-${customer.id}`,
            })

        }

        const hasilTx2 = await tulisHasilSinkron(customer.id, refs.channel, hasilSinkron)

        if (hasilTx2.status) {
            return sendError(res, hasilTx2.status, hasilTx2.message)
        }

        return res.json(bentukResponseSinkron(hasilTx2.data, hasilSinkron))

    } catch (err) {

        console.error(`[${labelLog} safety-net]`, err)

        try {

            await Customer.update(
                { sap_sync_status: 'SYNC_FAILED' },
                { where: { id: customer.id, sap_sync_status: 'SYNCING' } }
            )

        } catch (writeErr) {

            // Non-transaksional dan best-effort SENGAJA -- kalau tulisan
            // pemulihan ini sendiri gagal (mis. DB memang lagi
            // bermasalah), baris TETAP tersangkut SYNCING, tapi error
            // ASLINYA (err) tetap yang dilaporkan ke klien di bawah,
            // bukan writeErr -- keduanya tetap dicatat di log server.
            console.error(`[${labelLog} safety-net write gagal]`, writeErr)

        }

        return sendServerError(res, err, `${labelLog} (safety-net)`)

    }

}

// ======================
// DECIDE (APPROVE / REJECT)
// ======================

exports.decide =
async (req, res) => {

    try {

        if (!PLAN_WRITER_ROLES.includes(req.user.role)) {
            return sendError(
                res,
                403,
                'Hanya supervisor ke atas yang boleh memutuskan New Outlet Order.'
            )
        }

        const { id } = req.params
        const { action, reason } = req.body || {}

        if (action !== 'APPROVE' && action !== 'REJECT') {
            return sendError(res, 400, 'action harus APPROVE atau REJECT.')
        }

        // Dihitung SEKALI, dipakai KEDUA jalur (REJECT dan APPROVE) --
        // lihat Critical 3 review. Dihitung DI LUAR transaksi APPROVE
        // di bawah: tidak bergantung pada baris customer sama sekali,
        // jadi tidak perlu ikut menahan waktu row-lock-nya.
        const subordinateIds = await resolveSubordinateUserIds(req.user)

        if (action === 'REJECT') {

            // Critical 3 review: role PLAN_WRITER_ROLES saja TIDAK CUKUP
            // -- tanpa ini, supervisor mana pun bisa reject/approve NOO
            // tim LAIN lewat id. Dibaca polos lebih dulu (REJECT sengaja
            // tanpa row-lock -- lihat komentar UPDATE atomik di bawah),
            // baru dicek subtree-nya, SEBELUM UPDATE apa pun dicoba.
            // noo_submitted_by TIDAK PERNAH berubah setelah baris dibuat
            // (tidak ada endpoint yang menulisnya lagi), jadi baca-lalu-
            // cek seperti ini tidak punya celah race pada FIELD itu --
            // race pada sap_sync_status tetap dijaga UPDATE atomik di
            // bawah, sama seperti sebelumnya.
            const existing = await Customer.findByPk(id)

            if (!existing) {
                return sendError(res, 404, 'New Outlet Order tidak ditemukan.')
            }

            const gerbangReject = assertWithinSubtree(subordinateIds, existing.noo_submitted_by)

            if (gerbangReject) {
                return sendError(res, gerbangReject.status, gerbangReject.message)
            }

            // UPDATE ... WHERE sap_sync_status = 'PENDING_APPROVAL' atomik
            // di level DB -- tidak butuh row-lock terpisah: dua REJECT (atau
            // REJECT+APPROVE) yang datang nyaris bersamaan pada baris yang
            // sama hanya satu yang bisa memenuhi WHERE ini, yang kalah
            // dapat affectedCount 0 (lihat Review Focus #1).
            const [affectedCount] = await Customer.update(
                {
                    sap_sync_status: 'REJECTED',
                    noo_rejected_reason: reason,
                    // Baris ditolak tetap ada sebagai jejak audit, tapi
                    // tidak boleh muncul sebagai outlet aktif (Nearby,
                    // picker, dashboard).
                    status: 'INACTIVE',
                    noo_decided_by: req.user.id,
                    noo_decided_at: new Date(),
                },
                {
                    where: {
                        id,
                        sap_sync_status: 'PENDING_APPROVAL',
                    },
                }
            )

            if (affectedCount === 0) {
                return sendError(
                    res,
                    409,
                    'NOO ini sudah diproses atau tidak ditemukan.'
                )
            }

            return res.json({ message: 'NOO ditolak.' })

        }

        // action === 'APPROVE'
        //
        // Kredit/piutang limit (credit_line/debt_line): opsional, default
        // credit_line 500000 untuk NOO (nanti bisa diubah lewat menu ajukan
        // limit kalau perlu diubah belakangan), debt_line default 0,
        // divalidasi DI SINI -- SEBELUM transaksi pertama dibuka sama sekali
        // -- sama gaya pesan error dengan pengecekan action di atas (brief
        // Task 6). Nilai tak terisi (undefined) pakai default; kalau diisi,
        // harus angka finite >= 0.
        const { credit_line: creditLineRaw, debt_line: debtLineRaw } = req.body || {}

        const creditLine = creditLineRaw === undefined ? 500000 : Number(creditLineRaw)

        if (!Number.isFinite(creditLine) || creditLine < 0) {
            return sendError(res, 400, 'credit_line harus angka >= 0.')
        }

        const debtLine = debtLineRaw === undefined ? 0 : Number(debtLineRaw)

        if (!Number.isFinite(debtLine) || debtLine < 0) {
            return sendError(res, 400, 'debt_line harus angka >= 0.')
        }

        // TRANSAKSI PERTAMA: row-lock, validasi akses + state + pemetaan
        // SAP, transisi ke SYNCING, COMMIT (lepas lock) -- SEBELUM
        // panggilan gateway, persis spec: bukan satu transaksi besar yang
        // menahan lock selama HTTP call ke SAP berlangsung.
        let hasilTx1

        try {

            hasilTx1 = await db.transaction(withShortLockWait(async (t) => {

                // Final review #5: nik/npwp_*/credit_line/debt_line dibaca
                // di sini untuk membentuk payload SAP (buildBusinessPartnerPayload
                // lewat payloadCustomer) -- defaultScope Customer membuang
                // kolom ini, jadi diambil balik eksplisit.
                const customer = await Customer.scope('withNooSensitiveFields').findByPk(id, {
                    transaction: t,
                    lock: t.LOCK.UPDATE,
                })

                if (!customer) {
                    return {
                        status: 409,
                        message: 'NOO ini sudah diproses atau tidak ditemukan.',
                    }
                }

                // Critical 3 review: gerbang akses DULU, SEBELUM membocorkan
                // status baris (409 "sudah diproses") ke pemanggil yang
                // bahkan tidak berhak lihat baris ini sama sekali.
                const gerbang = assertWithinSubtree(subordinateIds, customer.noo_submitted_by)

                if (gerbang) {
                    return gerbang
                }

                if (customer.sap_sync_status !== 'PENDING_APPROVAL') {
                    return {
                        status: 409,
                        message: 'NOO ini sudah diproses atau tidak ditemukan.',
                    }
                }

                const resolved = await resolveSapRefs(customer, t)

                if (resolved.status) {
                    return resolved
                }

                const attempt = (customer.noo_sync_attempts || 0) + 1

                await customer.update(
                    {
                        noo_sync_attempts: attempt,
                        sap_sync_status: 'SYNCING',
                        noo_sync_started_at: new Date(),
                        noo_decided_by: req.user.id,
                        noo_decided_at: new Date(),
                        credit_line: creditLine,
                        debt_line: debtLine,
                    },
                    { transaction: t }
                )

                return {
                    data: {
                        customer,
                        refs: resolved.refs,
                        attempt,
                    },
                }

            }))

        } catch (err) {

            if (isLockConflictError(err)) {
                return sendLockConflict(res)
            }

            return sendServerError(res, err, 'DECIDE NOO (APPROVE lock)')

        }

        if (hasilTx1.status) {
            return sendError(res, hasilTx1.status, hasilTx1.message)
        }

        const { customer, refs, attempt } = hasilTx1.data

        // DI LUAR transaksi apa pun: panggilan HTTP sungguhan ke gateway
        // SAP, bisa berdetik-detik, TIDAK BOLEH menahan koneksi pool lewat
        // transaksi terbuka. prosesSinkronDanRespon membawa jaring
        // pengaman safety-net-nya sendiri (Critical 2) dan membalas
        // response-nya sendiri.
        return await prosesSinkronDanRespon(res, customer, refs, attempt, req.user, 'DECIDE NOO (APPROVE)')

    } catch (err) {

        return sendServerError(res, err, 'DECIDE NOO')

    }

}

// ======================
// RETRY SYNC -- untuk baris SYNC_FAILED / DRY_RUN / SYNCING yatim
// ======================

exports.retrySync =
async (req, res) => {

    try {

        if (!PLAN_WRITER_ROLES.includes(req.user.role)) {
            return sendError(
                res,
                403,
                'Hanya supervisor ke atas yang boleh sinkron ulang New Outlet Order.'
            )
        }

        const { id } = req.params

        // Critical 3 review: dihitung di luar transaksi, sama alasan
        // dengan exports.decide -- tidak bergantung pada baris customer.
        const subordinateIds = await resolveSubordinateUserIds(req.user)

        let hasilTx1

        try {

            hasilTx1 = await db.transaction(withShortLockWait(async (t) => {

                // Final review #5: nik/npwp_*/credit_line/debt_line dibaca
                // di sini untuk membentuk payload SAP (buildBusinessPartnerPayload
                // lewat payloadCustomer) -- defaultScope Customer membuang
                // kolom ini, jadi diambil balik eksplisit.
                const customer = await Customer.scope('withNooSensitiveFields').findByPk(id, {
                    transaction: t,
                    lock: t.LOCK.UPDATE,
                })

                if (!customer) {
                    return {
                        status: 409,
                        message: 'NOO ini tidak dalam status yang bisa disinkron ulang.',
                    }
                }

                // Critical 3 review: gerbang akses DULU, SEBELUM membocorkan
                // status baris ke pemanggil yang tidak berhak lihat baris
                // ini sama sekali -- sama pola dengan exports.decide.
                const gerbang = assertWithinSubtree(subordinateIds, customer.noo_submitted_by)

                if (gerbang) {
                    return gerbang
                }

                // Pengecekan status PERSIS pola approve (lihat Review
                // Focus #1) -- hanya SYNC_FAILED/DRY_RUN, atau SYNCING yang
                // sudah pasti yatim (syncingSudahBasi). Baris yang sedang
                // SYNCING karena approve/retry lain masih berjalan ditolak
                // 409 di sini, SEBELUM pernah menyentuh gateway. Attempt
                // yatim tidak punya log, jadi bacaRiwayatSync otomatis
                // memperlakukannya sebagai mungkin sudah sampai SAP.
                if (
                    !RETRYABLE_SAP_SYNC_STATUSES.includes(customer.sap_sync_status) &&
                    !syncingSudahBasi(customer)
                ) {
                    return {
                        status: 409,
                        message: 'NOO ini tidak dalam status yang bisa disinkron ulang.',
                    }
                }

                // Mapping SAP dicek ULANG di sini, TIDAK di-skip -- admin
                // mungkin belum sempat membenahi channel/SlpCode sejak
                // kegagalan sebelumnya.
                const resolved = await resolveSapRefs(customer, t)

                if (resolved.status) {
                    return resolved
                }

                const attempt = (customer.noo_sync_attempts || 0) + 1

                await customer.update(
                    {
                        noo_sync_attempts: attempt,
                        sap_sync_status: 'SYNCING',
                        noo_sync_started_at: new Date(),
                    },
                    { transaction: t }
                )

                return {
                    data: {
                        customer,
                        refs: resolved.refs,
                        attempt,
                    },
                }

            }))

        } catch (err) {

            if (isLockConflictError(err)) {
                return sendLockConflict(res)
            }

            return sendServerError(res, err, 'RETRY SYNC NOO (lock)')

        }

        if (hasilTx1.status) {
            return sendError(res, hasilTx1.status, hasilTx1.message)
        }

        const { customer, refs, attempt } = hasilTx1.data

        return await prosesSinkronDanRespon(res, customer, refs, attempt, req.user, 'RETRY SYNC NOO')

    } catch (err) {

        return sendServerError(res, err, 'RETRY SYNC NOO')

    }

}

exports.buildIdempotencyKey = buildIdempotencyKey
exports.buildBusinessPartnerPayload = buildBusinessPartnerPayload
exports.validateNooExpansionFields = validateNooExpansionFields

// Export TEST-ONLY (prefix __ menandai bukan bagian API publik controller
// ini -- routes/noo.routes.js tidak dan tidak boleh memanggil ini
// langsung). Diekspor supaya Important 2 review (collision-bump loop dan
// cabang dryRun) bisa diuji unit tanpa DB/HTTP sungguhan, lewat mock
// globalThis.fetch -- lihat tests/unit/noo.controller.test.js.
exports.__jalankanSinkronKeSap = jalankanSinkronKeSap
exports.__arAccountForBranch = arAccountForBranch
exports.__jenisCustomerForPkp = jenisCustomerForPkp
exports.__pkpLabelForSap = pkpLabelForSap
exports.__idtkuFor = idtkuFor
exports.__syncingSudahBasi = syncingSudahBasi
exports.__BATAS_SYNCING_BASI_MS = BATAS_SYNCING_BASI_MS
