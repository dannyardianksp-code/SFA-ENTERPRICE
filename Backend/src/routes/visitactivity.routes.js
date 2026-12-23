const router = require('express').Router()
const controller = require('../controllers/visitActivity.controller')
const auth = require('../middleware/auth.middleware')
const uploadMemory = require('../middleware/uploadMemory.middleware')

// uploadMemory.any() -- jumlah dan nama field foto sekarang bergantung
// pada field_definitions activity yang dipilih (bisa 0, 1, atau
// beberapa field bertipe PHOTO), jadi tidak bisa lagi
// upload.single('photo') dengan satu nama field tetap. Controller
// mencocokkan tiap file lewat nama field "photo_<field_definition_id>".
// memoryStorage -- file cuma buffer di request, tidak ditulis ke disk
// oleh multer; storePhoto yang memutuskan ke gateway atau disk.
router.post('/', auth, uploadMemory.any(), controller.create)
router.get('/', auth, controller.getAll)
router.get('/visit/:id', auth, controller.getByVisit)
router.delete('/:id', auth, controller.remove)


module.exports = router