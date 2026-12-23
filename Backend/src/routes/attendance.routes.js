const router = require('express').Router()
const controller = require('../controllers/attendance.controller')
const auth = require('../middleware/auth.middleware')
const uploadMemory = require('../middleware/uploadMemory.middleware')

router.post('/checkin', auth, uploadMemory.single('photo'), controller.checkIn)
router.post('/checkout', auth, uploadMemory.single('photo'), controller.checkOut)
router.get('/today', auth, controller.getToday)
router.get('/report', auth, controller.getReport)
router.get('/', auth, controller.getAll)

module.exports = router
