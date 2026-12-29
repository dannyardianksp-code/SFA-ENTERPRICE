const router =
    require('express').Router()

const Channel =
    require('../models/channel.model')

const Area =
    require('../models/area.model')

const Class =
    require('../models/class.model')

const Activity =
    require('../models/activity.model')

const User =
    require('../models/user.model')

const auth =
    require('../middleware/auth.middleware')

const { sendError, sendServerError } =
    require('../utils/response.util')

const { USER_MANAGER_ROLES } =
    require('../utils/access.util')

router.get(

    '/',

    auth,

    async (req, res) => {

        const data =
            await Channel.findAll()

        res.json(data)

    }

)

// CREATE -- ADMINISTRATOR saja.
router.post(

    '/',

    auth,

    async (req, res) => {

        try {

            if (!req.user || !USER_MANAGER_ROLES.includes(req.user.role)) {
                return sendError(
                    res,
                    403,
                    'Hanya administrator yang boleh mengelola channel.'
                )
            }

            const { code, name } = req.body

            if (typeof code !== 'string' || code.trim() === '') {
                return sendError(res, 400, 'Code wajib diisi.')
            }

            if (typeof name !== 'string' || name.trim() === '') {
                return sendError(res, 400, 'Name wajib diisi.')
            }

            const channel = await Channel.create({
                code: code.trim(),
                name: name.trim(),
            })

            res.json(channel)

        } catch (err) {
            return sendServerError(res, err, 'CREATE CHANNEL')
        }

    }

)

// Daftar resmi GET /sap/customer-groups. Dibatasi di sini karena groupCode
// adalah field wajib yang divalidasi ketat SAP saat NOO di-approve.
const SAP_GROUP_CODES = [100, 102, 103, 104, 105, 106, 107, 108]

// UPDATE -- ADMINISTRATOR saja.
router.put(

    '/:id',

    auth,

    async (req, res) => {

        try {

            if (!req.user || !USER_MANAGER_ROLES.includes(req.user.role)) {
                return sendError(
                    res,
                    403,
                    'Hanya administrator yang boleh mengelola channel.'
                )
            }

            const channel = await Channel.findByPk(req.params.id)

            if (!channel) {
                return sendError(res, 404, 'Channel tidak ditemukan.')
            }

            const { code, name, sap_group_code, list_num } = req.body

            const perubahan = {}

            if (code !== undefined) perubahan.code = code
            if (name !== undefined) perubahan.name = name

            if (sap_group_code !== undefined) {

                const kosong =
                    sap_group_code === null ||
                    String(sap_group_code).trim() === ''

                // Dicocokkan sebagai teks supaya "102" dari form diterima
                // tanpa ikut meloloskan bentuk aneh seperti [102] / true.
                const cocok = ['string', 'number'].includes(typeof sap_group_code)
                    ? SAP_GROUP_CODES.find(k => String(k) === String(sap_group_code).trim())
                    : undefined

                if (!kosong && cocok === undefined) {
                    return sendError(
                        res,
                        400,
                        `sap_group_code harus salah satu dari ${SAP_GROUP_CODES.join(', ')}, atau kosong.`
                    )
                }

                perubahan.sap_group_code = kosong ? null : cocok

            }

            if (list_num !== undefined) {

                const kosong =
                    list_num === null ||
                    String(list_num).trim() === ''

                // Beda dari sap_group_code -- list_num TIDAK punya daftar
                // resmi (ListNum pricelist SAP bebas), jadi cuma divalidasi
                // sebagai bilangan bulat, bukan dicocokkan ke allow-list.
                const angka = ['string', 'number'].includes(typeof list_num)
                    ? Number(String(list_num).trim())
                    : NaN

                if (!kosong && !Number.isInteger(angka)) {
                    return sendError(
                        res,
                        400,
                        'list_num harus berupa bilangan bulat, atau kosong.'
                    )
                }

                perubahan.list_num = kosong ? null : angka

            }

            await channel.update(perubahan)

            res.json(channel)

        } catch (err) {
            return sendServerError(res, err, 'UPDATE CHANNEL')
        }

    }

)

// DELETE -- ADMINISTRATOR saja. Ditolak (400) kalau channel ini masih
// dipakai Area/Class/Activity/User -- semuanya nyimpen channel_id
// langsung tanpa FK constraint di database, jadi tanpa pengecekan
// manual ini penghapusan akan "berhasil" tapi meninggalkan baris-baris
// itu menunjuk ke channel_id yang sudah tidak ada.
router.delete(

    '/:id',

    auth,

    async (req, res) => {

        try {

            if (!req.user || !USER_MANAGER_ROLES.includes(req.user.role)) {
                return sendError(
                    res,
                    403,
                    'Hanya administrator yang boleh mengelola channel.'
                )
            }

            const channel = await Channel.findByPk(req.params.id)

            if (!channel) {
                return sendError(res, 404, 'Channel tidak ditemukan.')
            }

            const [jumlahArea, jumlahClass, jumlahActivity, jumlahUser] =
                await Promise.all([
                    Area.count({ where: { channel_id: req.params.id } }),
                    Class.count({ where: { channel_id: req.params.id } }),
                    Activity.count({ where: { channel_id: req.params.id } }),
                    User.count({ where: { channel_id: req.params.id } }),
                ])

            const jumlahDipakai =
                jumlahArea + jumlahClass + jumlahActivity + jumlahUser

            if (jumlahDipakai > 0) {

                const rincian = [
                    jumlahArea > 0 ? `${jumlahArea} area` : null,
                    jumlahClass > 0 ? `${jumlahClass} class` : null,
                    jumlahActivity > 0 ? `${jumlahActivity} activity` : null,
                    jumlahUser > 0 ? `${jumlahUser} user` : null,
                ].filter(Boolean).join(', ')

                return sendError(
                    res,
                    400,
                    `Channel ini tidak bisa dihapus -- masih dipakai oleh ${rincian}.`
                )
            }

            await channel.destroy()

            res.json({ message: 'Channel berhasil dihapus.' })

        } catch (err) {
            return sendServerError(res, err, 'DELETE CHANNEL')
        }

    }

)

module.exports =
    router
