const multer = require('multer')

const { photoFileFilter } = require('./photoFileFilter.util')

const uploadMemory = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024, // 5MB
        // memoryStorage = tiap file ditahan di RAM. Tanpa batas jumlah,
        // satu request .any() (visit-activity) bisa memaksa server
        // menampung N x 5MB. Tidak ada batas jumlah field PHOTO per
        // activity di kode/admin, jadi dipilih 10 -- jauh di atas
        // kebutuhan wajar (attendance/product cuma .single()).
        files: 10,
    },
    fileFilter: photoFileFilter,
})

module.exports = uploadMemory
