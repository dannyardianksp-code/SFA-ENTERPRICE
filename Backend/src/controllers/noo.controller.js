const { Op } = require('sequelize')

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
    SapGatewayError,
} = require('../services/sapGateway.service')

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

// ======================
// GET ALL NOO
// ======================

exports.getAll =
async (req, res) => {

    try {

        if (!PLAN_WRITER_ROLES.includes(req.user.role)) {
            return sendError(
                res,
                403,
                'Hanya supervisor ke atas yang boleh melihat antrean New Outlet Order.'
            )
        }

        const ids = await resolveSubordinateUserIds(req.user)

        const where = {
            ...ownerWhere(ids, 'noo_submitted_by'),

            // NOT_SYNCED bukan baris NOO (lihat Global Constraints Task 5)
            // -- customer biasa yang tidak pernah diajukan lewat NOO tidak
            // boleh ikut nongol di antrean ini.
            sap_sync_status: { [Op.ne]: 'NOT_SYNCED' },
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

        const data = await Customer.findAll({
            where,
            order: [['noo_submitted_at', 'DESC']],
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

        if (!PLAN_WRITER_ROLES.includes(req.user.role)) {
            return sendError(
                res,
                403,
                'Hanya supervisor ke atas yang boleh melihat New Outlet Order.'
            )
        }

        const customer = await Customer.findByPk(req.params.id)

        // NOT_SYNCED bukan baris NOO (lihat Global Constraints Task 5) --
        // diperlakukan sebagai tidak ditemukan, bukan baris NOO biasa.
        if (!customer || customer.sap_sync_status === 'NOT_SYNCED') {
            return sendError(
                res,
                404,
                'New Outlet Order tidak ditemukan.'
            )
        }

        const ids = await resolveSubordinateUserIds(req.user)

        const gerbang = assertWithinSubtree(ids, customer.noo_submitted_by)

        if (gerbang) {
            return sendError(res, gerbang.status, gerbang.message)
        }

        res.json(customer)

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

/**
 * Bentuk body `POST /sap/business-partners`, MURNI -- tidak menyentuh
 * database sama sekali. Dites langsung tanpa DB di
 * tests/unit/noo.controller.test.js.
 *
 * shipTo dan billTo SENGAJA array yang sama persis (brief: "billTo:
 * [sama]") -- NOO tidak membedakan alamat tagih/kirim, keduanya diisi
 * dari alamat customer yang sama.
 *
 * @param {{card_code:string,name:string,address:string,phone:string}} customer
 * @param {{channel:object, area:object, customerGroup:object, submitter:object}} refs
 * @returns {object}
 */
const buildBusinessPartnerPayload = (customer, { channel, area, customerGroup, submitter }) => {

    const alamat = [{
        code: customer.card_code,
        street: customer.address,
        country: 'ID',
    }]

    return {
        cardCode: customer.card_code,
        name: customer.name,
        groupCode: channel.sap_group_code,
        phone: customer.phone,
        shipTo: alamat,
        billTo: alamat,
        udf: {
            U_IDU_CC_CHANNEL: channel.code,
            U_IDU_CC_GRPCUST: customerGroup.code,
            U_IDU_CC_SALESMAN: submitter.sap_slpcode,
            U_IDU_AREA: area.code,
        },
    }

}

/**
 * Menulis 1 baris NooSyncLog untuk SATU hasil panggilan gateway --
 * sukses, gagal (hasil.ok === false), ATAUPUN throw (SapGatewayError
 * jaringan/timeout). Dipanggil persis sekali per percobaan di dalam
 * jalankanSinkronKeSap, termasuk tiap percobaan ulang akibat collision
 * card_code -- jadi riwayat lengkap tiap attempt tetap tercatat.
 *
 * @param {object} params
 */
const catatSyncLog = async ({ customerId, attempt, payload, hasil, errJaringan }) => {

    await NooSyncLog.create({
        customer_id: customerId,
        attempt_number: attempt,
        request_payload: payload,
        response_status: hasil ? hasil.status : null,
        response_body: hasil ? (hasil.data ?? hasil.error ?? null) : null,
        sap_code: hasil?.error?.sap?.code ?? hasil?.error?.code ?? null,
        sap_message:
            hasil?.error?.sap?.message ??
            hasil?.error?.message ??
            (errJaringan ? errJaringan.message : null),
        gateway_request_id: hasil?.requestId ?? null,
        created_at: new Date(),
    })

}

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

    for (;;) {

        const payloadCustomer = {
            card_code: cardCode,
            name: customer.name,
            address: customer.address,
            phone: customer.phone,
        }

        const payload = buildBusinessPartnerPayload(payloadCustomer, refs)
        const idempotencyKey = buildIdempotencyKey(customer.id, attempt)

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

        // HEURISTIK COLLISION CARD_CODE -- BELUM DIVALIDASI lawan pesan
        // error SAP asli (lihat spec "What's left to the builder").
        // Asumsi sementara: SAP menjawab 422 dengan pesan yang menyebut
        // "exist"/"sudah ada"/"duplicate" saat CardCode sudah dipakai.
        // Kalau asumsi ini salah, baris NOO akan jatuh ke SYNC_FAILED
        // biasa (retryable manual lewat retry-sync) -- bukan silent
        // loop atau data salah, jadi gagalnya AMAN, cuma kurang otomatis.
        const kemungkinanCollision =
            hasil.status === 422 &&
            /exist|sudah ada|duplicate/i.test(pesanError)

        if (kemungkinanCollision && attempt < MAX_CODE_ATTEMPTS) {

            attempt += 1

            cardCode = generateCandidateCardCode({
                storeName: customer.name,
                areaCode: refs.area.code,
                attempt: attempt - 1,
            })

            // Update non-transaksional, SENGAJA: baris ini sudah
            // 'SYNCING' (dijaga oleh transaksi pertama pemanggil), jadi
            // tidak ada request lain yang lolos pemeriksaan status untuk
            // ikut menyentuhnya -- row-lock di sini hanya menambah
            // round-trip tanpa mengubah keamanan konkurensinya.
            await Customer.update(
                { noo_sync_attempts: attempt, card_code: cardCode },
                { where: { id: customer.id } }
            )

            continue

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

        const row = await Customer.findByPk(customerId, {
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

    const [channel, area, customerGroup, submitter] = await Promise.all([
        Channel.findByPk(customer.channel_id, { transaction: t }),
        Area.findByPk(customer.area_id, { transaction: t }),
        CustomerGroup.findByPk(customer.customer_group_id, { transaction: t }),
        User.findByPk(customer.noo_submitted_by, { transaction: t }),
    ])

    // DUA pengecekan ini SEBELUM increment attempt / ubah status apa
    // pun -- lihat Review Focus #4. Baris customer masih utuh di
    // PENDING_APPROVAL (atau SYNC_FAILED/DRY_RUN untuk retry) kalau
    // salah satu gagal, supaya supervisor bisa langsung ulangi begitu
    // admin membenahi datanya, tanpa data NOO yang hilang/berubah.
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

    return { refs: { channel, area, customerGroup, submitter } }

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

        if (action === 'REJECT') {

            // UPDATE ... WHERE sap_sync_status = 'PENDING_APPROVAL' atomik
            // di level DB -- tidak butuh row-lock terpisah: dua REJECT (atau
            // REJECT+APPROVE) yang datang nyaris bersamaan pada baris yang
            // sama hanya satu yang bisa memenuhi WHERE ini, yang kalah
            // dapat affectedCount 0 (lihat Review Focus #1).
            const [affectedCount] = await Customer.update(
                {
                    sap_sync_status: 'REJECTED',
                    noo_rejected_reason: reason,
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
        // TRANSAKSI PERTAMA: row-lock, validasi state + pemetaan SAP,
        // transisi ke SYNCING, COMMIT (lepas lock) -- SEBELUM panggilan
        // gateway, persis spec: bukan satu transaksi besar yang menahan
        // lock selama HTTP call ke SAP berlangsung.
        let hasilTx1

        try {

            hasilTx1 = await db.transaction(withShortLockWait(async (t) => {

                const customer = await Customer.findByPk(id, {
                    transaction: t,
                    lock: t.LOCK.UPDATE,
                })

                if (!customer || customer.sap_sync_status !== 'PENDING_APPROVAL') {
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
                        noo_decided_by: req.user.id,
                        noo_decided_at: new Date(),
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
        // transaksi terbuka.
        const hasilSinkron = await jalankanSinkronKeSap(customer, refs, attempt, req.user)

        // TRANSAKSI KEDUA: row-lock lagi, re-cek SYNCING, tulis status akhir.
        let hasilTx2

        try {

            hasilTx2 = await tulisHasilSinkron(customer.id, refs.channel, hasilSinkron)

        } catch (err) {

            if (isLockConflictError(err)) {
                return sendLockConflict(res)
            }

            return sendServerError(res, err, 'DECIDE NOO (APPROVE interpretasi)')

        }

        if (hasilTx2.status) {
            return sendError(res, hasilTx2.status, hasilTx2.message)
        }

        return res.json(bentukResponseSinkron(hasilTx2.data, hasilSinkron))

    } catch (err) {

        return sendServerError(res, err, 'DECIDE NOO')

    }

}

// ======================
// RETRY SYNC -- untuk baris SYNC_FAILED / DRY_RUN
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

        let hasilTx1

        try {

            hasilTx1 = await db.transaction(withShortLockWait(async (t) => {

                const customer = await Customer.findByPk(id, {
                    transaction: t,
                    lock: t.LOCK.UPDATE,
                })

                // Row-lock + pengecekan status PERSIS pola approve (lihat
                // Review Focus #1) -- hanya SYNC_FAILED/DRY_RUN yang boleh
                // di-retry. Baris yang sedang SYNCING (termasuk karena
                // approve/retry lain sedang berjalan) ditolak 409 di sini,
                // SEBELUM pernah menyentuh gateway.
                if (
                    !customer ||
                    !RETRYABLE_SAP_SYNC_STATUSES.includes(customer.sap_sync_status)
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

        const hasilSinkron = await jalankanSinkronKeSap(customer, refs, attempt, req.user)

        let hasilTx2

        try {

            hasilTx2 = await tulisHasilSinkron(customer.id, refs.channel, hasilSinkron)

        } catch (err) {

            if (isLockConflictError(err)) {
                return sendLockConflict(res)
            }

            return sendServerError(res, err, 'RETRY SYNC NOO (interpretasi)')

        }

        if (hasilTx2.status) {
            return sendError(res, hasilTx2.status, hasilTx2.message)
        }

        return res.json(bentukResponseSinkron(hasilTx2.data, hasilSinkron))

    } catch (err) {

        return sendServerError(res, err, 'RETRY SYNC NOO')

    }

}

exports.buildIdempotencyKey = buildIdempotencyKey
exports.buildBusinessPartnerPayload = buildBusinessPartnerPayload
