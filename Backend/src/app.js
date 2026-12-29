require('dotenv').config()

const express = require('express')
const cors = require('cors')

const db = require('./config/database')
require('./models/relations')
const authRoutes = require('./routes/auth.routes')
const customerRoutes = require('./routes/customer.routes')
const productRoutes = require('./routes/product.routes')
const orderRoutes = require('./routes/order.routes')
const visitRoutes = require('./routes/visit.routes')
const visiActivityRoutes = require('./routes/visitactivity.routes')
const customerGroupRoutes = require('./routes/customerGroup.routes')
const visitPlanRoutes = require('./routes/visitPlan.routes')
const attendanceRoutes = require('./routes/attendance.routes')
const userRoutes = require('./routes/user.routes')
const activityRoutes = require('./routes/activity.routes')
const dashboardRoutes = require('./routes/dashboard.routes')
const userAreaRoutes = require('./routes/userArea.routes')



const app = express()

// middleware
app.use(cors())

// rawBody ditangkap buat verifikasi signature webhook GitHub (HMAC atas
// byte mentah, bukan hasil parse) -- lihat deploy.controller.js. Berlaku
// global (harmless buat route lain, cuma nyimpen buffer tambahan).
app.use(express.json({
    verify: (req, _res, buf) => {
        req.rawBody = buf
    },
}))

// routes
app.use('/api/auth', authRoutes)
app.use('/api/customers', customerRoutes)
app.use('/api/products', productRoutes)
app.use('/api/orders', orderRoutes)
app.use('/api/visits', visitRoutes)
app.use('/api/visit-activities', visiActivityRoutes)
app.use('/uploads', express.static('uploads'))
app.use('/api/customer-groups', customerGroupRoutes)
app.use('/api/visit-plans', visitPlanRoutes)
app.use('/api/attendances', attendanceRoutes)
app.use('/api/users', userRoutes)
app.use('/api/areas', require('./routes/area.routes'))
app.use('/api/channels', require('./routes/channel.routes'))
app.use('/api/payment-terms', require('./routes/paymentTerms.routes'))
app.use('/api/sap-slpcodes', require('./routes/sapSlpcode.routes'))
app.use('/api/classes', require('./routes/class.routes'))
app.use('/api/activities', require('./routes/activity.routes'))
app.use('/api/user-locations', require('./routes/userLocation.routes'))
app.use('/api/dashboard', dashboardRoutes)
app.use('/api/users',userAreaRoutes)
app.use('/api/role-menu-access', require('./routes/roleMenuAccess.routes'))
app.use('/api/payroll', require('./routes/payroll.routes'))
app.use('/api/incentive-rules', require('./routes/incentiveRule.routes'))
app.use('/api/excel-uploads', require('./routes/excelUpload.routes'))
app.use('/api/noo', require('./routes/noo.routes'))
app.use('/deploy-webhook', require('./routes/deploy.routes'))

// APK release didistribusikan langsung dari sini (bukan Play Store) --
// file-nya di releases/ (satu tingkat di atas Backend/, gitignored,
// di-upload manual ke server, TIDAK ikut git pull). Reuse port 4321
// yang sudah ke-port-forward di Mikrotik, jadi gak perlu daftarin
// port baru lagi cuma buat distribusi APK.
app.use('/download', express.static(require('path').join(__dirname, '..', '..', 'releases')))



// health check
app.get('/', (req, res) => {
    res.send('SFA API RUNNING 🚀')
})

// start server setelah DB connect
const PORT = process.env.PORT || 1000

db.authenticate()
    .then(() => {
        console.log('Database connected ✅')

        app.listen(PORT, () => {
            console.log(`Server running on port ${PORT}`)
        })
    })
    .catch(err => {
        console.error('DB error:', err)
    })