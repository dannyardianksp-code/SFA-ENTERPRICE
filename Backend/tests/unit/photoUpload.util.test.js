const { test, describe } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const fileGateway = require('../../src/services/fileGateway.service')

describe('storePhoto', () => {
  test('storePhoto: env gateway kosong -> fallback disk, gateway tidak dipanggil', async (t) => {
    delete process.env.FILE_GATEWAY_BASE_URL
    delete process.env.FILE_GATEWAY_API_KEY
    const spy = t.mock.method(fileGateway, 'uploadFile', async () => { throw new Error('tidak boleh dipanggil') })

    const { storePhoto } = require('../../src/utils/photoUpload.util')
    const hasil = await storePhoto(Buffer.from('isi'), 'uji-storephoto.jpg', 'image/jpeg', 'attendance')

    assert.strictEqual(spy.mock.callCount(), 0)
    assert.match(hasil, /^\/uploads\/\d+-uji-storephoto\.jpg$/)
    const lokasi = path.join(__dirname, '..', '..', 'uploads', hasil.replace('/uploads/', ''))
    assert.ok(fs.existsSync(lokasi))
    fs.unlinkSync(lokasi)
  })

  test('storePhoto: env gateway ADA, uploadFile sukses -> balikin id, tidak menulis ke disk', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    t.mock.method(fileGateway, 'uploadFile', async () => ({ id: 'f_xyz' }))

    const uploadsDir = path.join(__dirname, '..', '..', 'uploads')
    const sebelum = fs.readdirSync(uploadsDir)

    const { storePhoto } = require('../../src/utils/photoUpload.util')
    const hasil = await storePhoto(Buffer.from('isi'), 'uji-sukses.jpg', 'image/jpeg', 'attendance')

    assert.strictEqual(hasil, 'f_xyz')
    const sesudah = fs.readdirSync(uploadsDir)
    assert.deepStrictEqual(sesudah, sebelum)
  })

  test('storePhoto: env gateway ADA, uploadFile melempar FileGatewayError -> fallback disk (jalan darurat)', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    t.mock.method(fileGateway, 'uploadFile', async () => { throw new fileGateway.FileGatewayError('gateway down') })
    const warn = t.mock.method(console, 'warn', () => {})

    const { storePhoto } = require('../../src/utils/photoUpload.util')
    const hasil = await storePhoto(Buffer.from('isi'), 'uji-fallback.jpg', 'image/jpeg', 'attendance')

    assert.match(hasil, /^\/uploads\//)
    // Fallback tidak boleh diam-diam (I4).
    assert.strictEqual(warn.mock.callCount(), 1)
    assert.match(warn.mock.calls[0].arguments[0], /fallback ke disk lokal: gateway down/)
    const lokasi = path.join(__dirname, '..', '..', 'uploads', hasil.replace('/uploads/', ''))
    assert.ok(fs.existsSync(lokasi))
    fs.unlinkSync(lokasi)
  })

  test('storePhoto: env gateway ADA, uploadFile melempar error BUKAN FileGatewayError -> propagate, tidak fallback disk', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'
    t.mock.method(fileGateway, 'uploadFile', async () => { throw new Error('bug tak terduga') })

    const uploadsDir = path.join(__dirname, '..', '..', 'uploads')
    const sebelum = fs.readdirSync(uploadsDir)

    const { storePhoto } = require('../../src/utils/photoUpload.util')
    await assert.rejects(
      () => storePhoto(Buffer.from('isi'), 'uji-propagate.jpg', 'image/jpeg', 'attendance'),
      /bug tak terduga/
    )

    const sesudah = fs.readdirSync(uploadsDir)
    assert.deepStrictEqual(sesudah, sebelum)
  })

  test('storePhoto: folder uploads/ tidak ada -> dibuat ulang, fallback tetap jalan (bukan ENOENT)', async (t) => {
    delete process.env.FILE_GATEWAY_BASE_URL
    delete process.env.FILE_GATEWAY_API_KEY
    const os = require('os')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'storephoto-'))
    const cwdAsli = process.cwd()
    process.chdir(tmp)
    t.after(() => {
      process.chdir(cwdAsli)
      fs.rmSync(tmp, { recursive: true, force: true })
    })
    assert.ok(!fs.existsSync(path.join(tmp, 'uploads')))

    const { storePhoto } = require('../../src/utils/photoUpload.util')
    const hasil = await storePhoto(Buffer.from('isi'), 'uji-mkdir.jpg', 'image/jpeg', 'attendance')

    assert.match(hasil, /^\/uploads\/\d+-uji-mkdir\.jpg$/)
    assert.ok(fs.existsSync(path.join(tmp, 'uploads', hasil.replace('/uploads/', ''))))
  })
})

describe('deleteStoredPhoto', () => {
  test('gateway id -> fileGateway.deleteFile dipanggil', async (t) => {
    const del = t.mock.method(fileGateway, 'deleteFile', async () => {})
    const { deleteStoredPhoto } = require('../../src/utils/photoUpload.util')
    await deleteStoredPhoto('f_abc')
    assert.strictEqual(del.mock.callCount(), 1)
    assert.strictEqual(del.mock.calls[0].arguments[0], 'f_abc')
  })

  test('legacy_local -> file di uploads/ dihapus', async () => {
    const uploadsDir = path.join(__dirname, '..', '..', 'uploads')
    fs.mkdirSync(uploadsDir, { recursive: true })
    const nama = Date.now() + '-uji-delete.jpg'
    fs.writeFileSync(path.join(uploadsDir, nama), 'x')
    const { deleteStoredPhoto } = require('../../src/utils/photoUpload.util')
    await deleteStoredPhoto('/uploads/' + nama)
    assert.ok(!fs.existsSync(path.join(uploadsDir, nama)))
  })

  test('external / kosong / nilai rusak -> tidak melakukan apa pun, tidak throw', async (t) => {
    const del = t.mock.method(fileGateway, 'deleteFile', async () => {})
    const { deleteStoredPhoto } = require('../../src/utils/photoUpload.util')
    for (const v of ['https://x/y.jpg', null, undefined, '', 123, {}]) {
      await assert.doesNotReject(() => deleteStoredPhoto(v))
    }
    assert.strictEqual(del.mock.callCount(), 0)
  })

  test('file lokal sudah tidak ada -> diam, tidak throw, tidak warn', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {})
    const { deleteStoredPhoto } = require('../../src/utils/photoUpload.util')
    await assert.doesNotReject(() => deleteStoredPhoto('/uploads/tidak-ada-' + Date.now() + '.jpg'))
    assert.strictEqual(warn.mock.callCount(), 0)
  })

  test('unlink gagal selain ENOENT (mis. EACCES/EBUSY) -> tidak throw, cuma warn', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {})
    t.mock.method(fs, 'unlinkSync', () => {
      const e = new Error('EBUSY: resource busy or locked')
      e.code = 'EBUSY'
      throw e
    })
    const { deleteStoredPhoto } = require('../../src/utils/photoUpload.util')
    await assert.doesNotReject(() => deleteStoredPhoto('/uploads/terkunci.jpg'))
    assert.strictEqual(warn.mock.callCount(), 1)
  })

  test('deleteFile gateway throw tak terduga -> tetap tidak throw', async (t) => {
    t.mock.method(console, 'warn', () => {})
    t.mock.method(fileGateway, 'deleteFile', async () => { throw new Error('bug') })
    const { deleteStoredPhoto } = require('../../src/utils/photoUpload.util')
    await assert.doesNotReject(() => deleteStoredPhoto('f_abc'))
  })
})
