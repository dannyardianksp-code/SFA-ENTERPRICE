const router = require('express').Router()
const auth = require('../middleware/auth.middleware')
const uploadMemory = require('../middleware/uploadMemory.middleware')
const controller = require('../controllers/noo.controller')

router.post('/', auth, uploadMemory.single('photo'), controller.create)
router.get('/', auth, controller.getAll)
router.get('/:id', auth, controller.getById)
router.post('/:id/decide', auth, controller.decide)
router.post('/:id/retry-sync', auth, controller.retrySync)

module.exports = router
