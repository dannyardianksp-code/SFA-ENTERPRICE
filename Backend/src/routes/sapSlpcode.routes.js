const router =
    require('express').Router()

const SapSlpcode =
    require('../models/sapSlpcode.model')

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
            await SapSlpcode.findAll({ order: [['code', 'ASC']] })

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
                    'Hanya administrator yang boleh mengelola SAP SlpCode.'
                )
            }

            const { code, name, branch } = req.body

            if (typeof code !== 'string' || code.trim() === '') {
                return sendError(res, 400, 'Code wajib diisi.')
            }

            if (typeof name !== 'string' || name.trim() === '') {
                return sendError(res, 400, 'Name wajib diisi.')
            }

            const slpcode = await SapSlpcode.create({
                code: code.trim(),
                name: name.trim(),
                branch: typeof branch === 'string' && branch.trim() !== ''
                    ? branch.trim()
                    : null,
            })

            res.json(slpcode)

        } catch (err) {
            return sendServerError(res, err, 'CREATE SAP SLPCODE')
        }

    }

)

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
                    'Hanya administrator yang boleh mengelola SAP SlpCode.'
                )
            }

            const slpcode = await SapSlpcode.findByPk(req.params.id)

            if (!slpcode) {
                return sendError(res, 404, 'SAP SlpCode tidak ditemukan.')
            }

            const { code, name, branch } = req.body

            const perubahan = {}

            if (code !== undefined) {
                if (typeof code !== 'string' || code.trim() === '') {
                    return sendError(res, 400, 'Code tidak boleh kosong.')
                }
                perubahan.code = code.trim()
            }

            if (name !== undefined) {
                if (typeof name !== 'string' || name.trim() === '') {
                    return sendError(res, 400, 'Name tidak boleh kosong.')
                }
                perubahan.name = name.trim()
            }

            if (branch !== undefined) {
                perubahan.branch =
                    typeof branch === 'string' && branch.trim() !== ''
                        ? branch.trim()
                        : null
            }

            await slpcode.update(perubahan)

            res.json(slpcode)

        } catch (err) {
            return sendServerError(res, err, 'UPDATE SAP SLPCODE')
        }

    }

)

// DELETE -- ADMINISTRATOR saja. Ditolak (400) kalau code ini masih
// dipakai user manapun (users.sap_slpcode tidak punya FK constraint,
// jadi tanpa pengecekan manual ini penghapusan akan "berhasil" tapi
// meninggalkan user menunjuk ke kode yang sudah tidak ada di referensi).
router.delete(

    '/:id',

    auth,

    async (req, res) => {

        try {

            if (!req.user || !USER_MANAGER_ROLES.includes(req.user.role)) {
                return sendError(
                    res,
                    403,
                    'Hanya administrator yang boleh mengelola SAP SlpCode.'
                )
            }

            const slpcode = await SapSlpcode.findByPk(req.params.id)

            if (!slpcode) {
                return sendError(res, 404, 'SAP SlpCode tidak ditemukan.')
            }

            const jumlahUser =
                await User.count({ where: { sap_slpcode: slpcode.code } })

            if (jumlahUser > 0) {
                return sendError(
                    res,
                    400,
                    `SAP SlpCode ini tidak bisa dihapus -- masih dipakai oleh ${jumlahUser} user.`
                )
            }

            await slpcode.destroy()

            res.json({ message: 'SAP SlpCode berhasil dihapus.' })

        } catch (err) {
            return sendServerError(res, err, 'DELETE SAP SLPCODE')
        }

    }

)

module.exports =
    router
