/**
 * Migrasi foto lama (path /uploads/... yang sudah tersimpan di DB dari
 * sebelum file gateway ada, atau yang nyangkut gara-gara jalan darurat
 * disk sewaktu gateway sempat down) ke file gateway.
 *
 * Pakai: node scripts/migrate-photos-to-gateway.js [--dry-run]
 *
 * --dry-run: cuma scan + hitung + laporan per sumber. TANPA panggilan
 * fileGateway.uploadFile, TANPA UPDATE DB, TANPA fs.unlinkSync.
 *
 * Idempotent: baris yang nilainya sudah bukan /uploads/... (classifyPhotoValue
 * bukan 'legacy_local') otomatis tidak ke-scan lagi, jadi aman dijalankan
 * ulang kapan pun.
 */

const fs = require('fs')
const path = require('path')

const fileGateway = require('../src/services/fileGateway.service')
const { classifyPhotoValue } = require('../src/utils/photoValue.util')

const Attendance = require('../src/models/attendance.model')
const Product = require('../src/models/product.model')
const VisitActivity = require('../src/models/visitActivity.model')

/**
 * Pure helper -- scan tiap value STRING di objek field_values yang
 * classifyPhotoValue-nya 'legacy_local', balikin pasangan key-value
 * sesuai urutan properti objek.
 */
function scanFieldValuesForLegacyPaths(fieldValues) {
    return Object.entries(fieldValues)
        .filter(([, v]) => typeof v === 'string' && classifyPhotoValue(v) === 'legacy_local')
        .map(([key, value]) => ({ key, value }))
}

const MIME_PER_EKSTENSI = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
}

function tebakMimeType(namaFile) {
    const ekstensi = path.extname(namaFile).toLowerCase()
    return MIME_PER_EKSTENSI[ekstensi] || 'application/octet-stream'
}

function namaDariPath(urlRelatif) {
    return urlRelatif.slice('/uploads/'.length)
}

function pesanError(err) {
    return err.stack || err.message
}

/**
 * Upload satu file lokal ke gateway dan balikin id barunya.
 * Melempar error kalau baca file atau upload gagal -- pemanggil yang
 * menentukan apa yang terjadi berikutnya (warn + skip baris).
 */
async function uploadFileLokal(urlRelatif, category) {
    const nama = namaDariPath(urlRelatif)
    const buffer = fs.readFileSync(path.join('uploads', nama))
    const mimeType = tebakMimeType(nama)
    const { id } = await fileGateway.uploadFile(buffer, nama, mimeType, category)
    return { id, nama }
}

/**
 * Hapus file lokal yang foto-nya SUDAH berhasil dipindah ke gateway dan
 * SUDAH tersimpan di DB -- kegagalan di sini bukan kegagalan migrasi
 * (datanya sudah benar), cuma cleanup disk yang gagal, jadi dilog
 * terpisah dan tidak dianggap baris ini perlu di-retry.
 */
function bersihkanFileLokal(sumber, nama, konteks) {
    try {
        fs.unlinkSync(path.join('uploads', nama))
    } catch (err) {
        console.warn(
            `[${sumber}] migrasi OK (${konteks}) tapi gagal hapus file lokal uploads/${nama}, perlu cleanup manual: ${pesanError(err)}`
        )
    }
}

/**
 * Migrasi attendance (clock_in_photo_url / clock_out_photo_url). Dua
 * kolom foto bisa legacy_local sekaligus di baris yang sama -- upload
 * tiap kolom independen (gagal satu tidak menggagalkan yang lain), tapi
 * DB di-update sekali per baris (satu row.save() untuk kolom yang
 * berhasil), baru file lokal yang berhasil di-unlink.
 */
async function migrasiAttendance(dryRun) {
    const kolomFoto = ['clock_in_photo_url', 'clock_out_photo_url']
    const rows = await Attendance.findAll({ attributes: ['id', ...kolomFoto] })

    let jumlah = 0

    for (const row of rows) {
        const kolomLegacy = kolomFoto.filter((kolom) => classifyPhotoValue(row[kolom]) === 'legacy_local')
        jumlah += kolomLegacy.length

        if (dryRun || kolomLegacy.length === 0) continue

        const berhasil = []
        for (const kolom of kolomLegacy) {
            const nilaiAsli = row[kolom]
            try {
                const { id, nama } = await uploadFileLokal(nilaiAsli, 'attendance')
                row[kolom] = id
                berhasil.push({ kolom, nama })
            } catch (err) {
                console.warn(`[attendance] gagal migrasi id=${row.id} kolom=${kolom} (${nilaiAsli}): ${pesanError(err)}`)
            }
        }

        if (berhasil.length === 0) continue

        try {
            await row.save()
        } catch (err) {
            console.warn(`[attendance] upload sukses tapi gagal simpan DB utk id=${row.id}: ${pesanError(err)}`)
            continue
        }

        for (const { kolom, nama } of berhasil) {
            bersihkanFileLokal('attendance', nama, `id=${row.id} kolom=${kolom}`)
        }
    }

    return jumlah
}

/**
 * Migrasi satu baris product (photo_url).
 */
async function migrasiProduct(dryRun) {
    const rows = await Product.findAll({ attributes: ['id', 'photo_url'] })

    const tugas = rows.filter((row) => classifyPhotoValue(row.photo_url) === 'legacy_local')

    if (dryRun) return tugas.length

    for (const row of tugas) {
        const nilaiAsli = row.photo_url
        let hasilUpload

        try {
            hasilUpload = await uploadFileLokal(nilaiAsli, 'product')
            row.photo_url = hasilUpload.id
            await row.save()
        } catch (err) {
            console.warn(`[product] gagal migrasi id=${row.id} (${nilaiAsli}): ${pesanError(err)}`)
            continue
        }

        bersihkanFileLokal('product', hasilUpload.nama, `id=${row.id}`)
    }

    return tugas.length
}

/**
 * Migrasi visit_activities: kolom legacy top-level `photo_url` DAN JSON
 * `field_values` (sekaligus, satu kali query) -- satu baris bisa punya
 * beberapa foto legacy di kedua tempat itu bersamaan, jadi upload tiap
 * foto independen lalu DB di-update sekali per baris (satu row.save()
 * mencakup photo_url + seluruh key field_values yang berhasil), baru
 * file lokal yang berhasil di-unlink.
 */
async function migrasiVisitActivity(dryRun) {
    const rows = await VisitActivity.findAll({ attributes: ['id', 'photo_url', 'field_values'] })

    let jumlahPhotoUrl = 0
    let jumlahFieldValues = 0

    for (const row of rows) {
        const tugasBaris = []

        if (classifyPhotoValue(row.photo_url) === 'legacy_local') {
            tugasBaris.push({ jenis: 'photo_url', nilaiAsli: row.photo_url })
            jumlahPhotoUrl += 1
        }

        const fieldValueLegacy = scanFieldValuesForLegacyPaths(row.field_values || {})
        for (const { key, value } of fieldValueLegacy) {
            tugasBaris.push({ jenis: 'field_values', key, nilaiAsli: value })
        }
        jumlahFieldValues += fieldValueLegacy.length

        if (dryRun || tugasBaris.length === 0) continue

        const berhasil = []
        let fieldValuesBaru = null

        for (const tugas of tugasBaris) {
            try {
                const { id, nama } = await uploadFileLokal(tugas.nilaiAsli, 'visit-activity')

                if (tugas.jenis === 'photo_url') {
                    row.photo_url = id
                } else {
                    if (fieldValuesBaru === null) fieldValuesBaru = { ...row.field_values }
                    fieldValuesBaru[tugas.key] = id
                }

                berhasil.push({ ...tugas, nama })
            } catch (err) {
                const label = tugas.jenis === 'photo_url' ? 'photo_url' : `field_values key=${tugas.key}`
                console.warn(`[visit-activity] gagal migrasi id=${row.id} ${label} (${tugas.nilaiAsli}): ${pesanError(err)}`)
            }
        }

        if (berhasil.length === 0) continue

        if (fieldValuesBaru !== null) row.field_values = fieldValuesBaru

        try {
            await row.save()
        } catch (err) {
            console.warn(`[visit-activity] upload sukses tapi gagal simpan DB utk id=${row.id}: ${pesanError(err)}`)
            continue
        }

        for (const item of berhasil) {
            const konteks = item.jenis === 'photo_url' ? `id=${row.id} photo_url` : `id=${row.id} field_values key=${item.key}`
            bersihkanFileLokal('visit-activity', item.nama, konteks)
        }
    }

    return { jumlahPhotoUrl, jumlahFieldValues }
}

async function main() {
    const dryRun = process.argv.includes('--dry-run')

    const jumlahAttendance = await migrasiAttendance(dryRun)
    const jumlahProduct = await migrasiProduct(dryRun)
    const { jumlahPhotoUrl: jumlahVisitPhotoUrl, jumlahFieldValues: jumlahVisitFieldValues } = await migrasiVisitActivity(dryRun)

    const total = jumlahAttendance + jumlahProduct + jumlahVisitPhotoUrl + jumlahVisitFieldValues

    console.log(`${dryRun ? '[DRY RUN] ' : ''}Laporan migrasi foto lama ke file gateway:`)
    console.log(`  Attendance (clock_in/clock_out photo_url): ${jumlahAttendance} file`)
    console.log(`  Product (photo_url): ${jumlahProduct} file`)
    console.log(`  VisitActivity (photo_url legacy): ${jumlahVisitPhotoUrl} file`)
    console.log(`  VisitActivity (field_values): ${jumlahVisitFieldValues} file`)
    console.log(`  Total: ${total} file`)

    if (dryRun) {
        console.log('Dry run -- tidak ada panggilan gateway, UPDATE, atau penghapusan file.')
    }
}

if (require.main === module) {
    main()
        .then(() => process.exit(0))
        .catch((err) => {
            console.error('Migrasi gagal total:', err)
            process.exit(1)
        })
}

module.exports = {
    scanFieldValuesForLegacyPaths,
}
