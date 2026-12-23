const Product =
    require('../models/product.model')

const { sendServerError } = require('../utils/response.util')
const fileGateway = require('../services/fileGateway.service')
const { storePhoto, deleteStoredPhoto } = require('../utils/photoUpload.util')
const { collectGatewayIds, applyResolvedLink } = require('../utils/photoValue.util')

async function resolveProductPhotos(rows) {
    const ids = collectGatewayIds(rows.map(r => r.photo_url))
    const linkMap = await fileGateway.resolveLinks(ids)
    for (const r of rows) r.photo_url = applyResolvedLink(r.photo_url, linkMap)
}

// Dipakai juga oleh GET /visits/:id/products (visit.controller).
exports.resolveProductPhotos = resolveProductPhotos

// GET ALL
exports.getAll = async (req, res) => {

    try {

        const data =
            await Product.findAll({
                order: [['id', 'DESC']]
            })

        await resolveProductPhotos(data)

        res.json(data)

    } catch (err) {

        return sendServerError(res, err, 'GET ALL PRODUCT')

    }

}

// CREATE
exports.create = async (req, res) => {

    let fotoBaru

    try {

        // Foto ter-upload menang atas photo_url string (form
        // lama/legacy) -- sama pola dengan visitActivity/attendance:
        // req.file duluan, baru fallback ke body.
        const photoUrl = req.file
            ? (fotoBaru = await storePhoto(req.file.buffer, req.file.originalname, req.file.mimetype, 'product'))
            : (req.body.photo_url || null)

        // Field eksplisit, bukan Product.create(req.body) -- spread
        // body langsung ke model membiarkan klien menulis kolom mana
        // pun yang ada di tabel (termasuk id), bukan cuma yang memang
        // dimaksudkan endpoint ini.
        const data =
            await Product.create({
                code: req.body.code,
                name: req.body.name,
                price: req.body.price,
                uom: req.body.uom,
                is_active: req.body.is_active,
                category: req.body.category,
                item_group: req.body.item_group,
                photo_url: photoUrl,
            })

        // Baris sudah tersimpan dan merujuk foto ini -- kegagalan apa pun
        // sesudah titik ini tidak boleh menghapusnya lewat catch.
        fotoBaru = undefined

        // Sama dengan endpoint tulis lain: balas URL siap pakai, bukan
        // gateway id mentah.
        await resolveProductPhotos([data])

        res.json(data)

    } catch (err) {

        // storePhoto sudah menyimpan berkasnya (gateway atau jalan
        // darurat disk) sebelum Product.create sempat jalan -- kalau
        // create gagal (mis. code duplikat), berkasnya harus ikut
        // dihapus, bukan jadi yatim permanen.
        if (fotoBaru) await deleteStoredPhoto(fotoBaru)

        return sendServerError(res, err, 'CREATE PRODUCT')

    }

}

// UPDATE
exports.update = async (req, res) => {

    let fotoBaru

    try {

        // Diambil DULU (sebelum update) supaya tahu foto lama mana yang
        // jadi yatim kalau ada upload baru menggantikannya.
        const sebelum = req.file
            ? await Product.findByPk(req.params.id, { attributes: ['photo_url'] })
            : null

        // Tidak upload foto baru -> photo_url tetap dari body
        // (undefined kalau field ini memang tidak dikirim, dan
        // Sequelize membuang key undefined -- kolom lama tidak
        // tersentuh, bukan diam-diam dikosongkan).
        const photoUrl = req.file
            ? (fotoBaru = await storePhoto(req.file.buffer, req.file.originalname, req.file.mimetype, 'product'))
            : req.body.photo_url

        await Product.update(
            {
                code: req.body.code,
                name: req.body.name,
                price: req.body.price,
                uom: req.body.uom,
                is_active: req.body.is_active,
                category: req.body.category,
                item_group: req.body.item_group,
                photo_url: photoUrl,
            },
            {
                where: {
                    id: req.params.id
                }
            }
        )

        // UPDATE sudah commit dan baris merujuk foto BARU -- mulai sini
        // catch tidak boleh menghapusnya. Penting: harus SEBELUM hapus
        // foto lama di bawah, karena kalau itu gagal (EACCES/EBUSY saat
        // unlink) catch dulu malah menghapus foto baru yang sudah dirujuk.
        fotoBaru = undefined

        // Foto lama diganti foto baru -- berkas lamanya sudah tidak
        // direferensikan baris mana pun, jadi hapus supaya tidak
        // menumpuk yatim di /uploads (disajikan tanpa autentikasi) atau
        // nyangkut di file gateway.
        if (sebelum?.photo_url) await deleteStoredPhoto(sebelum.photo_url)

        res.json({
            message: 'Produk berhasil diperbarui.'
        })

    } catch (err) {

        // storePhoto sudah menyimpan berkas foto BARU sebelum
        // Product.update sempat jalan -- kalau update gagal (mis. code
        // duplikat), berkas itu harus ikut dihapus, bukan jadi yatim
        // permanen. Ini TIDAK menyentuh foto LAMA (`sebelum`) -- baris
        // produknya tidak berubah, jadi foto lamanya tetap sah dirujuk.
        if (fotoBaru) await deleteStoredPhoto(fotoBaru)

        return sendServerError(res, err, 'UPDATE PRODUCT')

    }

}

// DELETE
exports.remove = async (req, res) => {

    try {

        const produk = await Product.findByPk(req.params.id, {
            attributes: ['photo_url'],
        })

        await Product.destroy({
            where: {
                id: req.params.id
            }
        })

        if (produk?.photo_url) await deleteStoredPhoto(produk.photo_url)

        res.json({
            message: 'Produk berhasil dihapus.'
        })

    } catch (err) {

        return sendServerError(res, err, 'DELETE PRODUCT')

    }

}
