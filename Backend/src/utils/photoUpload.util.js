const fs = require('fs')
const path = require('path')
const fileGateway = require('../services/fileGateway.service')

function gatewayTerkonfigurasi() {
  return !!process.env.FILE_GATEWAY_BASE_URL && !!process.env.FILE_GATEWAY_API_KEY
}

function simpanKeDisk(buffer, originalName) {
  const nama = Date.now() + '-' + originalName
  // Pastikan folder ada: setelah migrasi ke gateway, uploads/ bisa saja
  // dihapus operator. Tanpa ini fallback darurat malah 500 (ENOENT).
  fs.mkdirSync('uploads', { recursive: true })
  fs.writeFileSync(path.join('uploads', nama), buffer)
  return `/uploads/${nama}`
}

async function storePhoto(buffer, originalName, mimeType, category) {
  if (!gatewayTerkonfigurasi()) {
    return simpanKeDisk(buffer, originalName)
  }

  try {
    const { id } = await fileGateway.uploadFile(buffer, originalName, mimeType, category)
    return id
  } catch (err) {
    if (!(err instanceof fileGateway.FileGatewayError)) throw err
    // Jangan diam-diam: gateway salah konfigurasi / mati harus kelihatan di
    // log PM2, dan jadi tanda migrasi perlu dijalankan ulang.
    console.warn('storePhoto: gateway gagal, fallback ke disk lokal: ' + err.message)
    return simpanKeDisk(buffer, originalName)
  }
}

module.exports = {
  storePhoto,
}
