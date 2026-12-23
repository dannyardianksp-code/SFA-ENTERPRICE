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
 * Migrasi satu baris attendance (clock_in_photo_url / clock_out_photo_url).
 */
async function migrasiAttendance(dryRun) {
    const kolomFoto = ['clock_in_photo_url', 'clock_out_photo_url']
    const rows = await Attendance.findAll()

    const tugas = []
    for (const row of rows) {
        for (const kolom of kolomFoto) {
            const nilai = row[kolom]
            if (classifyPhotoValue(nilai) === 'legacy_local') {
                tugas.push({ row, kolom, nilai })
            }
        }
    }

    if (dryRun) return tugas.length

    for (const { row, kolom, nilai } of tugas) {
        try {
            const { id, nama } = await uploadFileLokal(nilai, 'attendance')
            row[kolom] = id
            await row.save()
            fs.unlinkSync(path.join('uploads', nama))
        } catch (err) {
            console.warn(`[attendance] gagal migrasi id=${row.id} kolom=${kolom} (${nilai}): ${err.message}`)
        }
    }

    return tugas.length
}

/**
 * Migrasi satu baris product (photo_url).
 */
async function migrasiProduct(dryRun) {
    const rows = await Product.findAll()

    const tugas = rows.filter((row) => classifyPhotoValue(row.photo_url) === 'legacy_local')

    if (dryRun) return tugas.length

    for (const row of tugas) {
        try {
            const { id, nama } = await uploadFileLokal(row.photo_url, 'product')
            row.photo_url = id
            await row.save()
            fs.unlinkSync(path.join('uploads', nama))
        } catch (err) {
            console.warn(`[product] gagal migrasi id=${row.id} (${row.photo_url}): ${err.message}`)
        }
    }

    return tugas.length
}

/**
 * Migrasi visit_activities.photo_url (kolom legacy top-level).
 */
async function migrasiVisitActivityPhotoUrl(dryRun) {
    const rows = await VisitActivity.findAll()

    const tugas = rows.filter((row) => classifyPhotoValue(row.photo_url) === 'legacy_local')

    if (dryRun) return tugas.length

    for (const row of tugas) {
        try {
            const { id, nama } = await uploadFileLokal(row.photo_url, 'visit-activity')
            row.photo_url = id
            await row.save()
            fs.unlinkSync(path.join('uploads', nama))
        } catch (err) {
            console.warn(`[visit-activity.photo_url] gagal migrasi id=${row.id} (${row.photo_url}): ${err.message}`)
        }
    }

    return tugas.length
}

/**
 * Migrasi visit_activities.field_values (JSON, key per field_definition id).
 */
async function migrasiVisitActivityFieldValues(dryRun) {
    const rows = await VisitActivity.findAll()

    const tugas = []
    for (const row of rows) {
        const ditemukan = scanFieldValuesForLegacyPaths(row.field_values || {})
        for (const pasangan of ditemukan) {
            tugas.push({ row, ...pasangan })
        }
    }

    if (dryRun) return tugas.length

    for (const { row, key, value } of tugas) {
        try {
            const { id, nama } = await uploadFileLokal(value, 'visit-activity')
            const fv = { ...row.field_values }
            fv[key] = id
            row.field_values = fv
            await row.save()
            fs.unlinkSync(path.join('uploads', nama))
        } catch (err) {
            console.warn(`[visit-activity.field_values] gagal migrasi id=${row.id} key=${key} (${value}): ${err.message}`)
        }
    }

    return tugas.length
}

async function main() {
    const dryRun = process.argv.includes('--dry-run')

    const jumlahAttendance = await migrasiAttendance(dryRun)
    const jumlahProduct = await migrasiProduct(dryRun)
    const jumlahVisitPhotoUrl = await migrasiVisitActivityPhotoUrl(dryRun)
    const jumlahVisitFieldValues = await migrasiVisitActivityFieldValues(dryRun)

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
