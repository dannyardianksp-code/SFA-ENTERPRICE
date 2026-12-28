const router = require('express').Router()
const auth = require('../middleware/auth.middleware')
const controller = require('../controllers/noo.controller')

router.post('/', auth, controller.create)

module.exports = router
