const multer = require('multer')

const { photoFileFilter } = require('./photoFileFilter.util')

const uploadMemory = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024, // 5MB
    },
    fileFilter: photoFileFilter,
})

module.exports = uploadMemory
