const fs = require('fs')
const path = require('path')
const fileGateway = require('../services/fileGateway.service')

function gatewayTerkonfigurasi() {
  return !!process.env.FILE_GATEWAY_BASE_URL && !!process.env.FILE_GATEWAY_API_KEY
}

function simpanKeDisk(buffer, originalName) {
  const nama = Date.now() + '-' + originalName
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
    return simpanKeDisk(buffer, originalName)
  }
}

module.exports = {
  storePhoto,
}
