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
    getBusinessPartner,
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
            response_body: hasil ? (hasil.data ?? hasil.error ?? null) : null,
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
 * Apakah BusinessPartner `bp` (hasil `getBusinessPartner`) ini kemungkinan
 * besar MILIK NOO ini sendiri, bukan outlet lain yang kebetulan pakai
 * CardCode yang sama?
 *
 * Dipakai SEBELUM memperlakukan error 422 "CardCode sudah ada" sebagai
 * collision genuine yang perlu bump ke kandidat baru -- lihat Important 1
 * review: kalau attempt SEBELUMNYA sukses bikin BP di SAP tapi
 * responsnya tidak pernah sampai ke klien (timeout jaringan), baris NOO
 * ini jatuh ke SYNC_FAILED walau SAP-nya sudah benar. retry-sync
 * berikutnya akan ditolak SAP dengan 422 yang SAMA -- kalau itu dibaca
 * sebagai collision genuine, bump ke CardCode baru akan membuat
 * BusinessPartner KEDUA untuk outlet yang SAMA, melanggar Anti-Goal
 * spec ("klik dobel atau retry jaringan TIDAK BOLEH bikin BusinessPartner
 * dobel di SAP").
 *
 * HASIL TIGA KEADAAN (perbaikan putaran ketiga -- dua keadaan/boolean
 * TIDAK CUKUP: "tidak cocok" dulu mencampur dua situasi yang beda sama
 * sekali -- "terbukti BUKAN milik sendiri" vs "TIDAK BISA DIPASTIKAN sama
 * sekali" -- dan keduanya dulu diperlakukan identik, yaitu "aman
 * di-bump", padahal yang kedua TIDAK aman di-bump):
 *  - `'OWN'`   -- `U_IDU_CC_SALESMAN` (SlpCode submitter) DAN `name`
 *    (nama outlet) SAMA-SAMA ada & cocok di kedua sisi, DAN (`phone` ATAU
 *    `shipTo[0].street`, phone dicoba dulu) JUGA ada & cocok di kedua
 *    sisi -- bukti kuat BP ini milik NOO ini sendiri.
 *  - `'FOREIGN'` -- `U_IDU_CC_SALESMAN` ATAU `name` ada di KEDUA sisi
 *    TAPI SUNGGUH BEDA -- bukti positif BP ini milik entitas lain, aman
 *    di-bump. Phone/address TIDAK dipakai untuk menyimpulkan 'FOREIGN'
 *    (lihat 'UNKNOWN' di bawah) -- field itu boleh berubah/kosong tanpa
 *    berarti outletnya beda.
 *  - `'UNKNOWN'` -- SEMUA kasus lain: field identitas (`U_IDU_CC_SALESMAN`
 *    + `name`) sama sekali tidak ada di respons BP (mis. `{}`), ATAU
 *    salesman+nama cocok tapi phone/address TIDAK BISA dibandingkan
 *    (salah satu/kedua sisi kosong -- phone & address SAMA-SAMA field
 *    opsional di NOO, lihat `validateCreatePayload`) ATAU phone/address
 *    yang bisa dibandingkan ternyata BEDA. TIDAK BOLEH ditafsirkan ke
 *    arah mana pun oleh pemanggil -- bukan 'OWN' (jangan ditandai SYNCED
 *    tanpa bukti), bukan 'FOREIGN' juga (jangan di-bump -- berisiko bikin
 *    BusinessPartner dobel kalau ternyata ini memang punya sendiri dan
 *    phone/address-nya cuma belum terisi/berbeda format/berubah).
 *
 * @param {object|null} bp data dari getBusinessPartner (hasil.data)
 * @param {{submitter:object}} refs
 * @param {{name:string, phone?:string, address?:string}} customer
 * @returns {'OWN'|'FOREIGN'|'UNKNOWN'}
 */
const kemungkinanMilikSendiri = (bp, refs, customer) => {

    if (!bp) {
        return 'UNKNOWN'
    }

    // String kosong/spasi doang = TIDAK ADA data, sama seperti null -- UDF
    // yang belum terisi di SAP bukan bukti salesman-nya beda.
    const slpcodeBp = String(bp.udf?.U_IDU_CC_SALESMAN ?? '').trim()
    const slpcodeKita = String(refs.submitter?.sap_slpcode ?? '').trim()
    const slpcodeBisaDibandingkan = slpcodeBp.length > 0 && slpcodeKita.length > 0
    const slpcodeCocok = slpcodeBisaDibandingkan && slpcodeBp === slpcodeKita

    const namaBp = bp.name
    const namaKita = customer.name
    const namaBisaDibandingkan = !!namaBp && !!namaKita
    const namaCocok =
        namaBisaDibandingkan &&
        String(namaBp).trim().toUpperCase() === String(namaKita).trim().toUpperCase()

    // 'FOREIGN' -- bukti POSITIF beda entitas: salesman ATAU nama bisa
    // dibandingkan (ada di KEDUA sisi) dan SUNGGUH beda. Cukup salah satu
    // saja yang terbukti beda, tidak perlu keduanya.
    if ((slpcodeBisaDibandingkan && !slpcodeCocok) || (namaBisaDibandingkan && !namaCocok)) {
        return 'FOREIGN'
    }

    // Dari sini: tidak ada bukti beda. Untuk 'OWN', salesman DAN nama
    // harus SAMA-SAMA bisa dibandingkan dan SAMA-SAMA cocok -- kalau
    // salah satu tidak bisa dibandingkan (field identitas tidak ada di
    // respons BP sama sekali), tidak cukup buat 'OWN', jatuh ke
    // 'UNKNOWN'.
    if (!slpcodeCocok || !namaCocok) {
        return 'UNKNOWN'
    }

    const hanyaDigit = (s) => String(s ?? '').replace(/\D/g, '')
    const phoneBp = hanyaDigit(bp.phone)
    const phoneKita = hanyaDigit(customer.phone)

    if (phoneBp.length > 0 && phoneKita.length > 0) {
        return phoneBp === phoneKita ? 'OWN' : 'UNKNOWN'
    }

    const teksRapi = (s) => String(s ?? '').trim().toUpperCase()
    const alamatBp = teksRapi(bp.shipTo?.[0]?.street)
    const alamatKita = teksRapi(customer.address)

    if (alamatBp.length > 0 && alamatKita.length > 0) {
        return alamatBp === alamatKita ? 'OWN' : 'UNKNOWN'
    }

    // Phone MAUPUN address sama-sama tidak bisa dibandingkan (opsional,
    // kosong di salah satu/kedua sisi) -- salesman+nama cocok saja TIDAK
    // CUKUP buat 'OWN' (lihat komentar di atas), dan BUKAN 'FOREIGN' juga
    // karena tidak ada bukti beda -- 'UNKNOWN'.
    return 'UNKNOWN'

}

/**
 * Suffix 3-digit numerik di ekor sebuah card_code (format
 * generateCandidateCardCode: `{3 huruf}{areaCode}{3 digit}`), atau
 * `null` kalau 3 karakter terakhirnya bukan digit murni.
 *
 * @param {string|null|undefined} cardCode
 * @returns {number|null}
 */
const parseCardCodeSuffix = (cardCode) => {

    if (typeof cardCode !== 'string') {
        return null
    }

    const suffix = cardCode.slice(-3)

    if (!/^\d{3}$/.test(suffix)) {
        return null
    }

    return parseInt(suffix, 10)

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

    // Indeks 0-based TERTINGGI yang sudah dipakai generateCandidateCardCode
    // sejauh ini, dilacak TERPISAH dari `attempt` (Critical 1 review,
    // DAN perbaikan putaran kedua -- lihat di bawah).
    //
    // DISEED dari suffix NUMERIK card_code SAAT INI (customer.card_code),
    // BUKAN dari `attempt - 1`. `attempt` (noo_sync_attempts) dan suffix
    // card_code adalah DUA PENCACAH YANG TERPISAH: exports.create punya
    // loop retry-nya SENDIRI (MAX_CODE_ATTEMPTS lokal di situ) yang bisa
    // sudah membawa card_code ke suffix 002/003 SEMENTARA noo_sync_attempts
    // masih 0 -- keduanya tidak pernah dijamin sinkron. Kalau index di
    // sini tetap diseed dari `attempt - 1`, bump pertama akan
    // meregenerasi suffix 001 (atau mengulang suffix yang SUDAH baru saja
    // ditolak SAP), bukan benar-benar maju. Suffix aktual card_code
    // SELALU mencerminkan kandidat TERTINGGI yang pernah dipakai baris
    // ini, dari sumber APA PUN (create, atau bump sebelumnya) -- itulah
    // satu-satunya sumber kebenaran yang benar buat titik mulai di sini.
    //
    // Fallback ke `attempt - 1` HANYA kalau card_code tidak ada / bukan
    // berformat 3-digit di ekornya (seharusnya tidak pernah terjadi untuk
    // baris NOO yang sah, tapi gagal tertutup ke sesuatu yang masuk akal
    // lebih baik daripada melempar di sini).
    const suffixSaatIni = parseCardCodeSuffix(customer.card_code)
    let indeksKandidatTertinggi = suffixSaatIni !== null ? suffixSaatIni - 1 : attempt - 1

    /**
     * Mencari kandidat card_code BERIKUTNYA yang tersedia secara LOKAL
     * (tidak dipegang baris customer lain) dan menulisnya ke DB bersama
     * `noo_sync_attempts` -- dibatasi MAX_CODE_ATTEMPTS percobaan lokal
     * (Critical 1 review: SequelizeUniqueConstraintError pada tulisan
     * ini TIDAK BOLEH propagate ke luar jalankanSinkronKeSap, itu akan
     * membuat baris tersangkut di SYNCING karena transaksi kedua tidak
     * pernah dijalankan).
     *
     * @returns {Promise<string|null>} cardCode baru yang BERHASIL ditulis, atau null kalau semua kandidat dalam budget ini sudah tertabrak index unik lokal juga.
     */
    const bumpKeKandidatBerikutnya = async () => {

        for (let percobaanLokal = 0; percobaanLokal < MAX_CODE_ATTEMPTS; percobaanLokal++) {

            indeksKandidatTertinggi += 1

            const kandidat = generateCandidateCardCode({
                storeName: customer.name,
                areaCode: refs.area.code,
                attempt: indeksKandidatTertinggi,
            })

            try {

                // Update non-transaksional, SENGAJA: baris ini sudah
                // 'SYNCING' (dijaga oleh transaksi pertama pemanggil),
                // jadi tidak ada request lain yang lolos pemeriksaan
                // status untuk ikut menyentuhnya -- row-lock di sini
                // hanya menambah round-trip tanpa mengubah keamanan
                // konkurensinya.
                await Customer.update(
                    { noo_sync_attempts: attempt, card_code: kandidat },
                    { where: { id: customer.id } }
                )

                return kandidat

            } catch (err) {

                if (err?.name !== 'SequelizeUniqueConstraintError') {
                    throw err
                }

                // Kandidat ini SUDAH dipakai baris customer LAIN (unique
                // index migration 034) -- lanjut ke indeks berikutnya,
                // BUKAN propagate (Critical 1).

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

        if (kemungkinanCollision) {

            // Important 1 review (Anti-Goal spec: "klik dobel atau retry
            // jaringan TIDAK BOLEH bikin BusinessPartner dobel di SAP"):
            // SEBELUM memperlakukan ini sebagai collision genuine yang
            // perlu bump ke CardCode baru, cek dulu apakah BP yang SAP
            // bilang "sudah ada" itu justru milik NOO ini SENDIRI dari
            // attempt sebelumnya (client timeout padahal SAP-nya sukses).
            //
            // DIJALANKAN TANPA DIGATE oleh `attempt < MAX_CODE_ATTEMPTS`
            // (perbaikan putaran kedua -- bug baru yang sempat masuk):
            // mengonfirmasi kepemilikan BUKAN "percobaan" yang dibatasi
            // budget, ini pemeriksaan FAKTA yang bisa menyelesaikan baris
            // jadi SYNCED bahkan di attempt TERAKHIR. Kalau ini digate
            // oleh budget yang sama dengan bump, begitu budget habis
            // (noo_sync_attempts KUMULATIF lintas retry-sync manual,
            // tidak pernah reset) pengecekan ini TIDAK PERNAH jalan lagi
            // walau BP-nya memang sudah ada -- baris permanen SYNC_FAILED
            // tanpa jalan balik lewat API.
            //
            // attempt === 1 DIKECUALIKAN (tidak memanggil GET sama
            // sekali): pada percobaan PERTAMA tidak mungkin ada percobaan
            // SEBELUMNYA oleh NOO ini yang sudah sukses di SAP, jadi
            // collision di sini SELALU tentang entitas lain -- tidak
            // ambigu, tidak perlu diverifikasi.
            let bpCheck = null
            let bpCheckError = null

            if (attempt > 1) {

                try {

                    bpCheck = await getBusinessPartner(cardCode)

                } catch (err) {

                    if (!(err instanceof SapGatewayError)) {
                        throw err
                    }

                    bpCheckError = err

                }

            }

            // Perbaikan putaran ketiga: kemungkinanMilikSendiri sekarang
            // mengembalikan TIGA keadaan ('OWN'/'FOREIGN'/'UNKNOWN'), BUKAN
            // boolean -- "gagal dikonfirmasi OWN" dan "terbukti FOREIGN"
            // dulu sama-sama jatuh ke "negasi dari OWN" dan diperlakukan
            // SAMA (aman di-bump), padahal 'UNKNOWN' (mis. phone/address
            // kosong di kedua sisi -- keduanya field OPSIONAL di NOO, lihat
            // validateCreatePayload -- atau respons BP tidak punya field
            // identitas sama sekali) sama sekali TIDAK aman di-bump: kalau
            // BP itu ternyata memang milik NOO ini sendiri, bump akan bikin
            // BusinessPartner KEDUA untuk outlet yang sama.
            const statusKepemilikan =
                (!bpCheckError && bpCheck?.ok && bpCheck.data)
                    ? kemungkinanMilikSendiri(bpCheck.data, refs, customer)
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
            // dikonfirmasi OWN" (perbaikan putaran kedua: {ok:false} dari
            // getBusinessPartner BUKAN sinyal "tidak ada", itu gateway
            // GAGAL MENJAWAB -- 429/500/502/503/401/403 semua bisa muncul
            // di sini; perbaikan putaran ketiga: 'UNKNOWN' dari
            // kemungkinanMilikSendiri JUGA bukan sinyal aman -- dulu
            // SEMUANYA salah diperlakukan sama seperti "tidak ditemukan,
            // aman bump"):
            //  - attempt === 1 (tidak mungkin ambigu, lihat komentar di
            //    atas), ATAU
            //  - GET EKSPLISIT bilang TIDAK ADA (`!bpCheck.ok &&
            //    bpCheck.status === 404` -- lihat getBusinessPartner di
            //    sapGateway.service.js: non-2xx APA PUN, termasuk 404,
            //    masuk cabang `{ok:false}`, jadi 404 harus dicek lewat
            //    `status`, BUKAN lewat `ok`), ATAU
            //  - GET berhasil, balas data BP sungguhan, DAN
            //    kemungkinanMilikSendiri mengembalikan 'FOREIGN' (bukti
            //    POSITIF beda entitas, bukan cuma "tidak match").
            // SETIAP hasil lain (gagal jaringan verifikasi, {ok:false}
            // dengan status SELAIN 404, ATAU 'UNKNOWN') TIDAK BOLEH
            // dianggap aman -- bukan tebak-tebakan, berhenti SYNC_FAILED.
            const terbuktiBukanMilikSendiri =
                attempt === 1 ||
                (!bpCheckError && !!bpCheck && !bpCheck.ok && bpCheck.status === 404) ||
                statusKepemilikan === 'FOREIGN'

            if (terbuktiBukanMilikSendiri && attempt < MAX_CODE_ATTEMPTS) {

                attempt += 1

                const kandidatBaru = await bumpKeKandidatBerikutnya()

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

                cardCode = kandidatBaru

                continue

            }

            if (bpCheckError) {

                // Tidak bisa dipastikan sama sekali (gagal jaringan saat
                // verifikasi) -- TIDAK menebak ke arah mana pun. Bump ke
                // CardCode baru di sini BERISIKO bikin BP dobel kalau
                // ternyata collision ini memang punya sendiri; mengaku
                // SYNCED tanpa bukti juga berisiko salah. Berhenti,
                // SYNC_FAILED, biar manusia yang cek manual lewat
                // retry-sync setelah jaringan pulih.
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
                //    kemungkinanMilikSendiri mengembalikan 'UNKNOWN' --
                //    salesman+nama cocok tapi phone/address tidak bisa
                //    dibandingkan (atau beda), ATAU respons BP tidak punya
                //    field identitas sama sekali -- tidak terbukti milik
                //    sendiri, TAPI juga tidak terbukti bukan.
                // Diam-diam menganggap salah satu dari ini "aman di-bump"
                // adalah PERSIS pelanggaran Anti-Goal yang mau dicegah
                // fungsi ini -- berhenti, SYNC_FAILED, biar manusia yang
                // cek manual lewat retry-sync.
                return {
                    finalStatus: 'SYNC_FAILED',
                    cardCode,
                    attempt,
                    errorMessage:
                        statusKepemilikan === 'UNKNOWN'
                            ? `Tidak bisa memastikan apakah CardCode ${cardCode} di SAP adalah milik NOO ini sendiri atau outlet lain (data identitas tidak cukup untuk dibandingkan) -- dihentikan untuk mencegah BusinessPartner dobel, bukan ditebak.`
                            : `Tidak bisa memastikan status CardCode ${cardCode} di SAP (verifikasi membalas status ${bpCheck?.status ?? 'tidak diketahui'}, bukan "tidak ditemukan") -- dihentikan untuk mencegah BusinessPartner dobel, bukan ditebak.`,
                    requestId: hasil.requestId,
                    httpStatus: hasil.status,
                }

            }

            // terbuktiBukanMilikSendiri true TAPI budget attempt sudah
            // habis (attempt >= MAX_CODE_ATTEMPTS) -- jatuh ke return
            // generik di bawah.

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
 * SYNCING selamanya: retrySync menolak baris yang masih SYNCING, jadi
 * tanpa jaring ini satu-satunya jalan balik adalah SQL manual.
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
        // TRANSAKSI PERTAMA: row-lock, validasi akses + state + pemetaan
        // SAP, transisi ke SYNCING, COMMIT (lepas lock) -- SEBELUM
        // panggilan gateway, persis spec: bukan satu transaksi besar yang
        // menahan lock selama HTTP call ke SAP berlangsung.
        let hasilTx1

        try {

            hasilTx1 = await db.transaction(withShortLockWait(async (t) => {

                const customer = await Customer.findByPk(id, {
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
        // transaksi terbuka. prosesSinkronDanRespon membawa jaring
        // pengaman safety-net-nya sendiri (Critical 2) dan membalas
        // response-nya sendiri.
        return await prosesSinkronDanRespon(res, customer, refs, attempt, req.user, 'DECIDE NOO (APPROVE)')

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

        // Critical 3 review: dihitung di luar transaksi, sama alasan
        // dengan exports.decide -- tidak bergantung pada baris customer.
        const subordinateIds = await resolveSubordinateUserIds(req.user)

        let hasilTx1

        try {

            hasilTx1 = await db.transaction(withShortLockWait(async (t) => {

                const customer = await Customer.findByPk(id, {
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
                // Focus #1) -- hanya SYNC_FAILED/DRY_RUN yang boleh
                // di-retry. Baris yang sedang SYNCING (termasuk karena
                // approve/retry lain sedang berjalan) ditolak 409 di sini,
                // SEBELUM pernah menyentuh gateway.
                if (!RETRYABLE_SAP_SYNC_STATUSES.includes(customer.sap_sync_status)) {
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

        return await prosesSinkronDanRespon(res, customer, refs, attempt, req.user, 'RETRY SYNC NOO')

    } catch (err) {

        return sendServerError(res, err, 'RETRY SYNC NOO')

    }

}

exports.buildIdempotencyKey = buildIdempotencyKey
exports.buildBusinessPartnerPayload = buildBusinessPartnerPayload

// Export TEST-ONLY (prefix __ menandai bukan bagian API publik controller
// ini -- routes/noo.routes.js tidak dan tidak boleh memanggil ini
// langsung). Diekspor supaya Important 2 review (collision-bump loop dan
// cabang dryRun) bisa diuji unit tanpa DB/HTTP sungguhan, lewat mock
// globalThis.fetch -- lihat tests/unit/noo.controller.test.js.
exports.__jalankanSinkronKeSap = jalankanSinkronKeSap
