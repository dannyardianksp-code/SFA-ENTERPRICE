const fs = require('fs')
const path = require('path')

const { Op } =
    require('sequelize')

const VisitActivity =
    require('../models/visitActivity.model')

const Visit =
    require('../models/visit.model')

const Customer =
    require('../models/customer.model')

const CustomerGroup =
    require('../models/customerGroup.model')

const User =
    require('../models/user.model')

const Activity =
    require('../models/activity.model')

const ActivityFieldDefinition =
    require('../models/activityFieldDefinition.model')

const { sendError, sendServerError } =
    require('../utils/response.util')

const {
    resolveSubordinateUserIds,
    ownerWhere,
} = require('../utils/access.util')

const { parseId } =
    require('../utils/id.util')

const fileGateway = require('../services/fileGateway.service')
const { storePhoto } = require('../utils/photoUpload.util')
const { classifyPhotoValue, collectGatewayIds, applyResolvedLink } = require('../utils/photoValue.util')

/**
 * Resolve gateway id (kolom legacy photo_url DAN field PHOTO di dalam
 * field_values) jadi URL yang bisa langsung dipakai client, satu batch
 * request ke file gateway buat semua baris sekaligus -- bukan per
 * baris/per field, supaya daftar activity yang banyak field foto tidak
 * jadi N+1 request ke gateway. Dipakai create/getAll/getByVisit.
 */
async function resolveVisitActivityPhotos(rows) {
    const photoDefIdsUntuk = (row) =>
        (row.Activity?.FieldDefinitions || [])
            .filter(d => d.field_type === 'PHOTO')
            .map(d => d.id)

    const semuaId = []
    for (const row of rows) {
        semuaId.push(row.photo_url)
        const fv = row.field_values
        for (const defId of photoDefIdsUntuk(row)) semuaId.push(fv[defId])
    }

    const linkMap = await fileGateway.resolveLinks(collectGatewayIds(semuaId))

    for (const row of rows) {
        row.photo_url = applyResolvedLink(row.photo_url, linkMap)
        const fv = { ...row.field_values }
        for (const defId of photoDefIdsUntuk(row)) {
            if (fv[defId] !== undefined) fv[defId] = applyResolvedLink(fv[defId], linkMap)
        }
        row.field_values = fv
    }
}

/**
 * Validasi + susun field_values dari body+files terhadap daftar
 * field_definitions activity yang dipilih. Menggantikan
 * ACTIVITY_FIELD_RULES/validateActivityFields yang hardcode di kode --
 * sekarang field activity dibaca dari database (activity_field_definitions),
 * jadi activity baru tidak perlu deploy ulang.
 *
 * @returns {{error: string}|{fieldValues: object, photoUploads: {fieldId: number, file: object}[]}}
 */
const SUMBER_FOTO_VALID = ['CAMERA', 'GALLERY']

const validateDanSusunFieldValues = (fieldDefs, body, files) => {

    let mentah = {}

    if (typeof body.values === 'string' && body.values) {
        try {
            mentah = JSON.parse(body.values)
        } catch {
            return { error: 'Format values tidak valid (harus JSON).' }
        }
    }

    const fieldValues = {}
    const photoUploads = []

    for (const def of fieldDefs) {

        if (def.field_type === 'PHOTO') {

            const file = files.find(f => f.fieldname === `photo_${def.id}`)

            if (!file) {
                if (def.required) {
                    return { error: `Foto "${def.label}" wajib diisi.` }
                }
                continue
            }

            // Upload sungguhan (storePhoto, bisa gagal/butuh I/O) BUKAN
            // tugas fungsi murni ini -- cuma dicatat di sini, dieksekusi
            // controller SETELAH seluruh validasi lolos, supaya field
            // lain yang gagal validasi tidak menyebabkan upload yang
            // sudah kepalang jalan jadi sia-sia/yatim.
            photoUploads.push({ fieldId: def.id, file })

            // Opsional -- kamera langsung vs pilih dari galeri, dikirim
            // klien lewat key terpisah di JSON `values` yang sama
            // (bukan field definition sungguhan, jadi tidak ikut
            // divalidasi/ditampilkan sebagai field biasa). Nilai yang
            // tidak dikenal/field lama dari sebelum fitur ini diam-diam
            // diabaikan, bukan ditolak -- informasi tambahan, bukan
            // syarat activity bisa tersimpan.
            const sumber = mentah[`photo_source_${def.id}`]
            if (SUMBER_FOTO_VALID.includes(sumber)) {
                fieldValues[`photo_source_${def.id}`] = sumber
            }

            continue

        }

        const nilai = mentah[def.id]

        if (nilai === undefined || nilai === null || String(nilai).trim() === '') {
            if (def.required) {
                return { error: `Field "${def.label}" wajib diisi.` }
            }
            continue
        }

        if (def.field_type === 'NUMBER') {
            if (Number.isNaN(Number(nilai))) {
                return { error: `Field "${def.label}" harus berupa angka.` }
            }
            fieldValues[def.id] = Number(nilai)
            continue
        }

        if (def.field_type === 'DROPDOWN') {
            if (!def.options || !def.options.includes(nilai)) {
                return { error: `Pilihan "${def.label}" tidak valid.` }
            }
            fieldValues[def.id] = nilai
            continue
        }

        // TEXT, DATE, PRODUCT -- disimpan apa adanya (string). PRODUCT
        // tidak divalidasi balik ke tabel products di sini: pilihannya
        // sudah dibatasi di UI (dropdown diisi dari GET /products),
        // sama seperti DROPDOWN mempercayai pilihan yang dikirim client.
        fieldValues[def.id] = String(nilai)

    }

    return { fieldValues, photoUploads }

}

// ======================
// CREATE
// ======================

exports.create = async (req, res) => {

    // Foto yang SUDAH kepalang tersimpan (gateway atau jalan darurat
    // disk) lewat loop storePhoto di bawah -- dilacak di sini supaya,
    // kalau VisitActivity.create gagal SETELAH satu atau lebih foto
    // berhasil disimpan (mis. client_ref kalah race unique constraint,
    // lihat komentar di dekat catch), SEMUANYA bisa dibersihkan, bukan
    // cuma yang pertama.
    const fotoTersimpan = []

    try {

        const files = req.files || []

        const visitId = parseId(req.body.visit_id)

        if (visitId === null) {
            // memoryStorage -- tidak ada apa pun di disk/gateway yang
            // perlu dibersihkan di jalur ini, file cuma buffer di
            // memori, hilang begitu request selesai.
            return sendError(res, 400, 'Id kunjungan tidak valid.')
        }

        const visit = await Visit.findByPk(visitId)

        if (!visit) {
            return sendError(res, 404, 'Kunjungan tidak ditemukan.')
        }

        // Personal, sama seperti checkIn -- SPG mencatat activity
        // kunjungannya sendiri, bukan milik orang lain.
        if (visit.user_id !== req.user.id) {
            return sendError(res, 403, 'Kunjungan ini bukan milik Anda.')
        }

        const activityId = parseId(req.body.activity_id)

        if (activityId === null) {
            return sendError(res, 400, 'Id tipe activity tidak valid.')
        }

        const activityDipilih = await Activity.findByPk(activityId)

        if (!activityDipilih) {
            return sendError(res, 400, 'Tipe activity tidak ditemukan.')
        }

        // Activity yang channel_id-nya diisi hanya boleh dipakai di
        // customer dengan channel yang sama -- NULL berarti berlaku di
        // semua channel. Ini cek server-side, bukan cuma sembunyikan
        // pilihan di UI: mencegah panggilan API langsung memilih
        // activity channel lain lewat dropdown yang seharusnya sudah
        // difilter.
        if (activityDipilih.channel_id !== null) {

            const customer = await Customer.findByPk(visit.customer_id)

            if (
                !customer ||
                customer.channel_id !== activityDipilih.channel_id
            ) {
                return sendError(
                    res,
                    400,
                    'Tipe activity ini tidak berlaku untuk channel customer ini.'
                )
            }

        }

        // client_ref: dibikin di HP (lihat activity-queue di mobile),
        // dipakai antrian offline biar retry (otomatis tiap 30 detik
        // atau tombol "Sync Sekarang") tidak bikin activity dobel kalau
        // request sebelumnya SEBENARNYA sudah sukses tapi respons-nya
        // yang gagal sampai ke HP (mis. koneksi putus pas balik).
        const clientRef =
            typeof req.body.client_ref === 'string' && req.body.client_ref
                ? req.body.client_ref
                : null

        if (clientRef) {

            const sudahAda = await VisitActivity.findOne({
                where: { client_ref: clientRef },
                include: [{
                    model: Activity,
                    as: 'Activity',
                    include: [{ model: ActivityFieldDefinition, as: 'FieldDefinitions' }],
                }],
            })

            if (sudahAda) {
                // Sudah pernah dibuat lewat request client_ref yang sama
                // -- belum ada foto yang diupload sama sekali di titik
                // ini (loop storePhoto ada di bawah), jadi tidak ada
                // yang perlu dibersihkan. Tapi baris lama ini TETAP perlu
                // di-resolve -- kalau tidak, retry client_ref (jalur yang
                // justru paling sering kena gateway: mobile ngulang
                // otomatis tiap 30 detik kalau koneksi putus) membalas
                // field foto berisi gateway id mentah, bukan signed URL.
                await resolveVisitActivityPhotos([sudahAda])
                return res.json(sudahAda)
            }

        }

        const fieldDefs = await ActivityFieldDefinition.findAll({
            where: { activity_id: activityId },
            order: [['display_order', 'ASC']],
        })

        const hasilValidasi = validateDanSusunFieldValues(fieldDefs, req.body, files)

        if (hasilValidasi.error) {
            return sendError(res, 400, hasilValidasi.error)
        }

        // Upload sungguhan baru terjadi DI SINI, setelah seluruh
        // validasi (termasuk field lain yang bisa gagal setelah field
        // PHOTO tervalidasi) sudah lolos -- kalau field lain gagal,
        // tidak ada foto yang kepalang terupload lalu jadi sia-sia.
        //
        // Paralel, bukan satu-satu: beberapa foto x satu round-trip
        // gateway masing-masing bisa mendekati timeout client mobile
        // (15 detik). allSettled (bukan Promise.all) supaya SEMUA yang
        // berhasil tetap tercatat di fotoTersimpan dulu -- kalau ada yang
        // gagal, catch di bawah masih bisa membersihkan yang sudah
        // kepalang tersimpan.
        const { photoUploads } = hasilValidasi
        const hasilUpload = await Promise.allSettled(photoUploads.map(({ file }) =>
            storePhoto(file.buffer, file.originalname, file.mimetype, 'visit-activity')
        ))
        hasilUpload.forEach((h, i) => {
            if (h.status !== 'fulfilled') return
            fotoTersimpan.push(h.value)
            hasilValidasi.fieldValues[photoUploads[i].fieldId] = h.value
        })
        const uploadGagal = hasilUpload.find(h => h.status === 'rejected')
        if (uploadGagal) throw uploadGagal.reason

        // Field eksplisit, bukan spread req.body -- pelajaran yang sama
        // dari POST /api/visit-plans di sub-proyek kebocoran data. Kolom
        // tetap lama (product_name..photo_url) SENGAJA tidak diisi lagi
        // -- field_values satu-satunya sumber data untuk baris baru.
        const activity = await VisitActivity.create({
            visit_id: visitId,
            activity_id: activityId,
            field_values: hasilValidasi.fieldValues,
            client_ref: clientRef,
        })

        // Baris sudah commit dan merujuk semua foto ini -- kalau reload
        // findByPk di bawah gagal (error DB sesaat) atau balik null, catch
        // TIDAK boleh menghapus foto yang sekarang sah dirujuk baris itu.
        fotoTersimpan.length = 0

        // Dimuat ulang dengan include Activity supaya bentuk responsnya
        // sama dengan getAll/getByVisit -- mobile langsung dapat nama
        // tipe tanpa request kedua.
        const hasil = await VisitActivity.findByPk(activity.id, {
            include: [{
                    model: Activity,
                    as: 'Activity',
                    include: [{ model: ActivityFieldDefinition, as: 'FieldDefinitions' }],
                }],
        })

        await resolveVisitActivityPhotos([hasil])

        res.json(hasil)

    } catch (err) {

        // Kalau VisitActivity.create gagal SETELAH satu atau lebih foto
        // kepalang tersimpan (mis. dua request client_ref yang sama
        // nyaris bersamaan lolos dari cek findOne di atas dan baru
        // ketahuan lewat unique index idx_visit_activities_client_ref di
        // database), SEMUA foto yang sempat tersimpan di loop di atas
        // harus ikut dibersihkan -- bukan cuma yang pertama, karena satu
        // activity bisa punya banyak field PHOTO sekaligus.
        for (const value of fotoTersimpan) {
            await hapusFileFoto(value)
        }

        return sendServerError(res, err, 'CREATE VISIT ACTIVITY')
    }

}

// ======================
// GET ALL
// ======================

exports.getAll = async (req, res) => {

    try {


        const loginUser =

            await User.findByPk(

                req.user.id

            )

        if (!loginUser) {
            return sendError(res, 404, 'User tidak ditemukan.')
        }

        // Satu aturan: rantai supervisor_id. null berarti tidak
        // dibatasi, jadi visitWhere dibiarkan kosong — tapi
        // `required: true` pada include Visit di bawah TETAP, karena itu
        // yang menjamin activity tanpa kunjungan induk tidak ikut
        // terkirim.
        const bolehDilihat =
            await resolveSubordinateUserIds(loginUser)

        const visitWhere = ownerWhere(bolehDilihat)

        // ?mine=1 dan ?customer_id opsional -- opt-in eksplisit dipakai
        // layar Report Customer (mobile), sama pola dengan ?mine=1 dan
        // ?customer_id di GET /api/visits. Perilaku default (tanpa
        // parameter) TIDAK berubah -- sfa-web/app/visits/activity/list
        // /page.tsx memanggil endpoint ini tanpa mine/customer_id sama
        // sekali dan mengharapkan daftar subtree penuh.
        if (req.query.mine === '1') {
            visitWhere.user_id = loginUser.id
        }

        const customerId = Number(req.query.customer_id)
        if (Number.isInteger(customerId) && customerId > 0) {
            visitWhere.customer_id = customerId
        }

        const {

            startDate,

            endDate,

            product

        } = req.query

        const whereCondition = {}

        // ======================
        // FILTER DATE
        // ======================

        if (

            startDate &&
            endDate

        ) {

            whereCondition.created_at = {

                [Op.between]: [

                    new Date(startDate),

                    new Date(endDate)

                ]

            }

        }

        if (product) {

            whereCondition.product_name = {

                [Op.substring]:
                    product

            }

        }



        const data =

            await VisitActivity.findAll({

                where:
                    whereCondition,

                include: [

                    // ======================
                    // VISIT
                    // ======================

                    {

                        model: Visit,

                        required: true,

                        where: visitWhere,

                        include: [

                            {
                                model: Customer,
                                include: [
                                    { model: CustomerGroup, attributes: ['name'] }
                                ]
                            },

                            {
                                model: User,
                                attributes: ['id', 'name']
                            }

                        ]

                    },

                    // ======================
                    // ACTIVITY
                    // ======================

                    {

                        model: Activity,

                        as: 'Activity',

                        include: [{ model: ActivityFieldDefinition, as: 'FieldDefinitions' }],

                    }

                ],

                order: [

                    ['created_at', 'DESC']

                ]

            })

        await resolveVisitActivityPhotos(data)

        res.json(data)



    }

    catch (err) {

        return sendServerError(
            res,
            err,
            'GET ALL VISIT ACTIVITY'
        )

    }

}

// ======================
// GET BY VISIT
// ======================

exports.getByVisit =
    async (req, res) => {

        try {

            const id = parseId(req.params.id)

            if (id === null) {
                return sendError(res, 400, 'Id kunjungan tidak valid.')
            }

            const bolehDilihat =
                await resolveSubordinateUserIds(req.user)

            const data =

                await VisitActivity.findAll({

                    where: {

                        visit_id: id

                    },

                    include: [

                        {
                            model: Visit,

                            // required: true WAJIB. Tanpa itu Sequelize
                            // menghasilkan LEFT JOIN, dan baris activity
                            // yang visit_id-nya menunjuk kunjungan tidak
                            // ada — atau di luar subtree — tetap lolos
                            // dengan Visit: null.
                            required: true,

                            where: ownerWhere(bolehDilihat),
                        },

                        // Include asli, dipertahankan supaya
                        // sfa-web/app/visit-detail/[id]/page.tsx tetap
                        // dapat a.Activity?.name.
                        {

                            model: Activity,

                            as: 'Activity',

                            include: [{ model: ActivityFieldDefinition, as: 'FieldDefinitions' }],

                        }

                    ],

                    order: [

                        ['created_at', 'DESC']

                    ]

                })

            await resolveVisitActivityPhotos(data)

            res.json(data)

        }

        catch (err) {

            return sendServerError(
                res,
                err,
                'VISIT ACTIVITY'
            )

        }

    }

// ======================
// DELETE
// ======================

/**
 * Hapus satu file foto berdasarkan nilai yang tersimpan di field_values
 * (atau kolom legacy photo_url) -- dual-path, mengikuti tempat ia
 * sebetulnya tersimpan: path lokal "/uploads/..." (disk, jalan darurat)
 * dihapus dari disk seperti sebelumnya; id dari file gateway dihapus
 * lewat fileGateway.deleteFile. URL eksternal (form lama/legacy) dan
 * kosong tidak melakukan apa pun. Diam-diam dilewati kalau filenya
 * sudah tidak ada -- hapus activity TIDAK BOLEH gagal cuma karena file
 * fisiknya sudah hilang duluan.
 */
async function hapusFileFoto(urlRelatif) {

    const jenis = classifyPhotoValue(urlRelatif)

    if (jenis === 'legacy_local') {

        const namaFile = urlRelatif.slice('/uploads/'.length)

        try {
            fs.unlinkSync(path.join('uploads', namaFile))
        } catch {
            // Sudah tidak ada -- bukan error buat alur hapus activity.
        }

    } else if (jenis === 'gateway_id') {

        await fileGateway.deleteFile(urlRelatif)

    }

}

/**
 * Hapus + input ulang, bukan edit in-place -- keputusan produk
 * (AddActivityScreen sudah cukup kompleks: 5 tipe field + foto+lokasi+
 * watermark, duplikasi logika prefill buat semua itu demi jalur koreksi
 * yang jarang dipakai tidak sepadan). Dibatasi SEBELUM checkout saja,
 * sama pola dengan VisitPlan yang cuma bisa diedit selagi PENDING --
 * activity milik kunjungan yang sudah selesai (checkout_time terisi)
 * adalah catatan historis, terkunci selamanya.
 */
exports.remove = async (req, res) => {

    try {

        const id = parseId(req.params.id)

        if (id === null) {
            return sendError(res, 400, 'Id activity tidak valid.')
        }

        const activity = await VisitActivity.findByPk(id, {
            include: [
                { model: Visit },
                {
                    model: Activity,
                    as: 'Activity',
                    include: [{ model: ActivityFieldDefinition, as: 'FieldDefinitions' }],
                },
            ],
        })

        if (!activity) {
            return sendError(res, 404, 'Activity tidak ditemukan.')
        }

        // Personal, sama seperti create -- SPG cuma boleh hapus activity
        // di kunjungannya sendiri.
        if (activity.Visit.user_id !== req.user.id) {
            return sendError(res, 403, 'Kunjungan ini bukan milik Anda.')
        }

        if (activity.Visit.checkout_time) {
            return sendError(
                res,
                400,
                'Kunjungan ini sudah checkout -- activity tidak bisa dihapus lagi.'
            )
        }

        // File foto DIHAPUS DULU, baru baris DB -- kalau urutan dibalik
        // dan unlink gagal di tengah jalan, baris DB sudah hilang padahal
        // filenya masih nyangkut (orphan permanen, tidak ada field_values
        // lagi buat melacaknya).
        const defs = activity.Activity?.FieldDefinitions || []
        const nilai = activity.field_values || {}

        for (const def of defs) {
            if (def.field_type === 'PHOTO') {
                await hapusFileFoto(nilai[def.id] ?? nilai[String(def.id)])
            }
        }

        await activity.destroy()

        res.json({ message: 'Activity berhasil dihapus.' })

    } catch (err) {
        return sendServerError(res, err, 'DELETE VISIT ACTIVITY')
    }

}

// Diekspor cuma buat tes unit -- fungsi murni, tidak menyentuh
// req/res/DB, jadi bisa diuji langsung tanpa server.
exports.validateDanSusunFieldValues = validateDanSusunFieldValues

