const router =
    require('express').Router()

const PaymentTerms =
    require('../models/paymentTerms.model')

const Customer =
    require('../models/customer.model')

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
            await PaymentTerms.findAll()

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
                    'Hanya administrator yang boleh mengelola payment term.'
                )
            }

            const { code, name } = req.body

            if (typeof code !== 'string' || code.trim() === '') {
                return sendError(res, 400, 'Code wajib diisi.')
            }

            if (typeof name !== 'string' || name.trim() === '') {
                return sendError(res, 400, 'Name wajib diisi.')
            }

            const paymentTerm = await PaymentTerms.create({
                code: code.trim(),
                name: name.trim(),
            })

            res.json(paymentTerm)

        } catch (err) {
            return sendServerError(res, err, 'CREATE PAYMENT TERM')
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
                    'Hanya administrator yang boleh mengelola payment term.'
                )
            }

            const paymentTerm = await PaymentTerms.findByPk(req.params.id)

            if (!paymentTerm) {
                return sendError(res, 404, 'Payment term tidak ditemukan.')
            }

            const { code, name, group_num } = req.body

            const perubahan = {}

            if (code !== undefined) perubahan.code = code
            if (name !== undefined) perubahan.name = name

            if (group_num !== undefined) {

                const kosong =
                    group_num === null ||
                    String(group_num).trim() === ''

                // Dicocokkan sebagai teks supaya "102" dari form diterima --
                // tidak ada daftar resmi di sini (beda dari sap_group_code
                // channel), group_num cuma perlu berupa bilangan bulat.
                const angka = ['string', 'number'].includes(typeof group_num)
                    ? Number(String(group_num).trim())
                    : NaN

                if (!kosong && !Number.isInteger(angka)) {
                    return sendError(
                        res,
                        400,
                        'group_num harus berupa bilangan bulat, atau kosong.'
                    )
                }

                perubahan.group_num = kosong ? null : angka

            }

            await paymentTerm.update(perubahan)

            res.json(paymentTerm)

        } catch (err) {
            return sendServerError(res, err, 'UPDATE PAYMENT TERM')
        }

    }

)

// DELETE -- ADMINISTRATOR saja. Ditolak (400) kalau payment term ini
// masih dipakai Customer -- customers.payment_term_id PUNYA FK constraint
// ke payment_terms(id) (lihat migrations/039), jadi tanpa pengecekan
// manual ini penghapusan akan ditolak MySQL dengan error 500 mentah.
// Guard ini dicek lebih dulu supaya responsnya 400 yang jelas.
router.delete(

    '/:id',

    auth,

    async (req, res) => {

        try {

            if (!req.user || !USER_MANAGER_ROLES.includes(req.user.role)) {
                return sendError(
                    res,
                    403,
                    'Hanya administrator yang boleh mengelola payment term.'
                )
            }

            const paymentTerm = await PaymentTerms.findByPk(req.params.id)

            if (!paymentTerm) {
                return sendError(res, 404, 'Payment term tidak ditemukan.')
            }

            const jumlahCustomer =
                await Customer.count({ where: { payment_term_id: req.params.id } })

            if (jumlahCustomer > 0) {
                return sendError(
                    res,
                    400,
                    `Payment term ini tidak bisa dihapus -- masih dipakai oleh ${jumlahCustomer} customer.`
                )
            }

            await paymentTerm.destroy()

            res.json({ message: 'Payment term berhasil dihapus.' })

        } catch (err) {
            return sendServerError(res, err, 'DELETE PAYMENT TERM')
        }

    }

)

module.exports =
    router
