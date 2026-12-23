const fs = require('fs')
const path = require('path')
const fileGateway = require('../services/fileGateway.service')
const { classifyPhotoValue } = require('./photoValue.util')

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

/**
 * Hapus foto yang tersimpan, dual-path mengikuti tempat ia sebetulnya
 * berada: id file gateway -> fileGateway.deleteFile; path lokal
 * "/uploads/..." (data lama / jalan darurat disk) -> unlink dari folder
 * uploads/ yang sama dengan simpanKeDisk (cwd-relative, sama dengan
 * express.static('uploads')). URL eksternal, kosong, atau nilai rusak:
 * tidak melakukan apa pun.
 *
 * TIDAK PERNAH THROW -- dipanggil dari catch block dan dari posisi
 * setelah commit (hapus foto lama), di mana kegagalan hapus tidak boleh
 * mengubah hasil operasi utama. File yang memang sudah tidak ada diam
 * saja; kegagalan lain (EACCES/EBUSY, dst) cuma di-warn.
 */
async function deleteStoredPhoto(value) {
  try {
    const jenis = classifyPhotoValue(value)

    if (jenis === 'gateway_id') {
      await fileGateway.deleteFile(value)
      return
    }

    if (jenis === 'legacy_local') {
      try {
        fs.unlinkSync(path.join('uploads', value.slice('/uploads/'.length)))
      } catch (err) {
        if (err.code !== 'ENOENT') {
          console.warn(`deleteStoredPhoto: gagal hapus ${value}: ${err.message}`)
        }
      }
    }
  } catch (err) {
    console.warn(`deleteStoredPhoto: gagal hapus ${value}: ${err.message}`)
  }
}

module.exports = {
  storePhoto,
  deleteStoredPhoto,
}
