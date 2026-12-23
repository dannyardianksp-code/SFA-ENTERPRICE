/**
 * Migrasi foto lama (path /uploads/... yang sudah tersimpan di DB dari
 * sebelum file gateway ada, atau yang nyangkut gara-gara jalan darurat
 * disk sewaktu gateway sempat down) ke file gateway.
 *
 * Pakai: node scripts/migrate-photos-to-gateway.js [--dry-run]
 *
 * --dry-run: cuma scan + hitung + laporan per sumber (termasuk berapa
 * rujukan yang file-nya sudah hilang di disk lokal). TANPA panggilan
 * fileGateway.uploadFile, TANPA UPDATE DB, TANPA fs.unlinkSync. Tidak
 * butuh env FILE_GATEWAY_*.
 *
 * Mode eksekusi: batal di awal kalau FILE_GATEWAY_BASE_URL /
 * FILE_GATEWAY_API_KEY belum di-set. Path yang sama di beberapa rujukan
 * cuma di-upload sekali, dan file lokal baru dihapus di AKHIR run kalau
 * semua rujukannya sudah tersimpan di DB (lihat buatPelacakFile). Laporan
 * akhir: migrated / failed / unlink-gagal per sumber.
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

function lokasiLokal(urlRelatif) {
    return path.join('uploads', namaDariPath(urlRelatif))
}

/**
 * Upload satu file lokal ke gateway dan balikin id barunya.
 * Melempar error kalau baca file atau upload gagal -- pemanggil yang
 * menentukan apa yang terjadi berikutnya (warn + skip).
 */
async function uploadFileLokal(urlRelatif, category) {
    const nama = namaDariPath(urlRelatif)
    const buffer = fs.readFileSync(lokasiLokal(urlRelatif))
    const mimeType = tebakMimeType(nama)
    const { id } = await fileGateway.uploadFile(buffer, nama, mimeType, category)
    return { id }
}

/**
 * Pelacak file lokal untuk SATU kali jalan script (lintas semua sumber).
 *
 * Kenapa perlu: satu path /uploads/... bisa dirujuk lebih dari satu
 * tempat (di dev: photo_url legacy == salah satu field_values di baris
 * yang sama; di production bisa saja lintas baris). Tanpa pelacak ini,
 * tiap rujukan meng-upload ulang file yang sama (objek gateway dobel),
 * dan -- lebih parah -- rujukan pertama meng-unlink file-nya, sehingga
 * rujukan berikutnya gagal readFileSync selamanya (foto hilang permanen).
 *
 * Cara kerja:
 * - daftarkan(): setiap rujukan legacy dihitung per path.
 * - upload(): satu path di-upload SEKALI; rujukan berikutnya memakai id
 *   yang sama (cache). Upload gagal tidak di-cache -- rujukan lain boleh
 *   mencoba lagi.
 * - tandaiTersimpan(): dipanggil setelah row.save() yang memuat rujukan
 *   itu sukses.
 * - bersihkan(): dipanggil SEKALI di akhir run. File lokal cuma di-unlink
 *   kalau SEMUA rujukannya sudah tersimpan di DB; kalau ada satu saja yang
 *   gagal, file dipertahankan supaya run berikutnya masih bisa
 *   memigrasikannya.
 */
function buatPelacakFile({ upload = uploadFileLokal, unlink = (p) => fs.unlinkSync(p) } = {}) {
    const rujukan = new Map() // urlRelatif -> { total, tersimpan, sumber }
    const cache = new Map()   // urlRelatif -> Promise<{ id }>

    return {
        daftarkan(urlRelatif, sumber) {
            const r = rujukan.get(urlRelatif)
            if (r) r.total += 1
            else rujukan.set(urlRelatif, { total: 1, tersimpan: 0, sumber })
        },

        async upload(urlRelatif, category) {
            if (!cache.has(urlRelatif)) {
                const janji = upload(urlRelatif, category)
                cache.set(urlRelatif, janji)
                janji.catch(() => cache.delete(urlRelatif))
            }
            return cache.get(urlRelatif)
        },

        tandaiTersimpan(urlRelatif) {
            const r = rujukan.get(urlRelatif)
            if (r) r.tersimpan += 1
        },

        bersihkan() {
            const hasil = { dihapus: 0, dipertahankan: 0, gagal: [] }
            for (const [urlRelatif, r] of rujukan) {
                if (r.tersimpan === 0) continue
                if (r.tersimpan < r.total) {
                    hasil.dipertahankan += 1
                    console.warn(
                        `[${r.sumber}] file lokal ${urlRelatif} DIPERTAHANKAN: baru ${r.tersimpan}/${r.total} rujukan yang termigrasi -- jalankan ulang script`
                    )
                    continue
                }
                try {
                    unlink(lokasiLokal(urlRelatif))
                    hasil.dihapus += 1
                } catch (err) {
                    hasil.gagal.push({ urlRelatif, sumber: r.sumber })
                    console.warn(
                        `[${r.sumber}] migrasi OK tapi gagal hapus file lokal ${urlRelatif}, perlu cleanup manual: ${pesanError(err)}`
                    )
                }
            }
            return hasil
        },
    }
}

function buatStatistik() {
    return { kandidat: 0, hilangDiDisk: 0, migrated: 0, failed: 0, unlinkGagal: 0 }
}

/**
 * Catat satu rujukan legacy: tambah kandidat, daftarkan ke pelacak, dan
 * (buat laporan dry-run) cek apakah file-nya memang ada di disk.
 */
function catatKandidat(stat, pelacak, sumber, urlRelatif) {
    stat.kandidat += 1
    pelacak.daftarkan(urlRelatif, sumber)
    if (!fs.existsSync(lokasiLokal(urlRelatif))) stat.hilangDiDisk += 1
}

/**
 * Migrasi attendance (clock_in_photo_url / clock_out_photo_url). Dua
 * kolom foto bisa legacy_local sekaligus di baris yang sama -- upload
 * tiap kolom independen (gagal satu tidak menggagalkan yang lain), tapi
 * DB di-update sekali per baris (satu row.save() untuk kolom yang
 * berhasil). Hapus file lokal ditunda ke akhir run (lihat buatPelacakFile).
 */
async function migrasiAttendance(dryRun, pelacak) {
    const kolomFoto = ['clock_in_photo_url', 'clock_out_photo_url']
    const rows = await Attendance.findAll({ attributes: ['id', ...kolomFoto] })

    const stat = buatStatistik()

    for (const row of rows) {
        const kolomLegacy = kolomFoto.filter((kolom) => classifyPhotoValue(row[kolom]) === 'legacy_local')
        for (const kolom of kolomLegacy) catatKandidat(stat, pelacak, 'attendance', row[kolom])

        if (dryRun || kolomLegacy.length === 0) continue

        const berhasil = []
        for (const kolom of kolomLegacy) {
            const nilaiAsli = row[kolom]
            try {
                const { id } = await pelacak.upload(nilaiAsli, 'attendance')
                row[kolom] = id
                berhasil.push(nilaiAsli)
            } catch (err) {
                stat.failed += 1
                console.warn(`[attendance] gagal migrasi id=${row.id} kolom=${kolom} (${nilaiAsli}): ${pesanError(err)}`)
            }
        }

        if (berhasil.length === 0) continue

        try {
            await row.save()
        } catch (err) {
            stat.failed += berhasil.length
            console.warn(`[attendance] upload sukses tapi gagal simpan DB utk id=${row.id}: ${pesanError(err)}`)
            continue
        }

        stat.migrated += berhasil.length
        for (const nilaiAsli of berhasil) pelacak.tandaiTersimpan(nilaiAsli)
    }

    return stat
}

/**
 * Migrasi product (photo_url).
 */
async function migrasiProduct(dryRun, pelacak) {
    const rows = await Product.findAll({ attributes: ['id', 'photo_url'] })

    const stat = buatStatistik()
    const tugas = rows.filter((row) => classifyPhotoValue(row.photo_url) === 'legacy_local')
    for (const row of tugas) catatKandidat(stat, pelacak, 'product', row.photo_url)

    if (dryRun) return stat

    for (const row of tugas) {
        const nilaiAsli = row.photo_url

        try {
            const { id } = await pelacak.upload(nilaiAsli, 'product')
            row.photo_url = id
            await row.save()
        } catch (err) {
            stat.failed += 1
            console.warn(`[product] gagal migrasi id=${row.id} (${nilaiAsli}): ${pesanError(err)}`)
            continue
        }

        stat.migrated += 1
        pelacak.tandaiTersimpan(nilaiAsli)
    }

    return stat
}

/**
 * Migrasi visit_activities: kolom legacy top-level `photo_url` DAN JSON
 * `field_values` (sekaligus, satu kali query) -- satu baris bisa punya
 * beberapa foto legacy di kedua tempat itu bersamaan, jadi upload tiap
 * foto independen lalu DB di-update sekali per baris (satu row.save()
 * mencakup photo_url + seluruh key field_values yang berhasil). Path yang
 * sama di photo_url dan field_values cuma di-upload sekali (pelacak).
 */
async function migrasiVisitActivity(dryRun, pelacak) {
    const rows = await VisitActivity.findAll({ attributes: ['id', 'photo_url', 'field_values'] })

    const statPhotoUrl = buatStatistik()
    const statFieldValues = buatStatistik()

    for (const row of rows) {
        const tugasBaris = []

        if (classifyPhotoValue(row.photo_url) === 'legacy_local') {
            tugasBaris.push({ jenis: 'photo_url', nilaiAsli: row.photo_url, stat: statPhotoUrl })
            catatKandidat(statPhotoUrl, pelacak, 'visit-activity:photo_url', row.photo_url)
        }

        for (const { key, value } of scanFieldValuesForLegacyPaths(row.field_values || {})) {
            tugasBaris.push({ jenis: 'field_values', key, nilaiAsli: value, stat: statFieldValues })
            catatKandidat(statFieldValues, pelacak, 'visit-activity:field_values', value)
        }

        if (dryRun || tugasBaris.length === 0) continue

        const berhasil = []
        let fieldValuesBaru = null

        for (const tugas of tugasBaris) {
            try {
                const { id } = await pelacak.upload(tugas.nilaiAsli, 'visit-activity')

                if (tugas.jenis === 'photo_url') {
                    row.photo_url = id
                } else {
                    if (fieldValuesBaru === null) fieldValuesBaru = { ...row.field_values }
                    fieldValuesBaru[tugas.key] = id
                }

                berhasil.push(tugas)
            } catch (err) {
                tugas.stat.failed += 1
                const label = tugas.jenis === 'photo_url' ? 'photo_url' : `field_values key=${tugas.key}`
                console.warn(`[visit-activity] gagal migrasi id=${row.id} ${label} (${tugas.nilaiAsli}): ${pesanError(err)}`)
            }
        }

        if (berhasil.length === 0) continue

        if (fieldValuesBaru !== null) row.field_values = fieldValuesBaru

        try {
            await row.save()
        } catch (err) {
            for (const tugas of berhasil) tugas.stat.failed += 1
            console.warn(`[visit-activity] upload sukses tapi gagal simpan DB utk id=${row.id}: ${pesanError(err)}`)
            continue
        }

        for (const tugas of berhasil) {
            tugas.stat.migrated += 1
            pelacak.tandaiTersimpan(tugas.nilaiAsli)
        }
    }

    return { statPhotoUrl, statFieldValues }
}

/**
 * Pre-flight mode eksekusi: tanpa env gateway, semua baris cuma akan gagal
 * satu per satu (fetch ke "undefined/v1/files"). Dry-run tidak butuh env
 * karena tidak memanggil gateway sama sekali.
 */
function cekEnvGateway(env = process.env) {
    const kurang = ['FILE_GATEWAY_BASE_URL', 'FILE_GATEWAY_API_KEY'].filter((k) => !env[k])
    return kurang.length === 0 ? null : `Env ${kurang.join(', ')} belum di-set -- migrasi dibatalkan. (Dry-run tidak butuh env ini.)`
}

async function main() {
    const dryRun = process.argv.includes('--dry-run')

    if (!dryRun) {
        const pesan = cekEnvGateway()
        if (pesan) {
            console.error(pesan)
            return 1
        }
    }

    const pelacak = buatPelacakFile()

    const statAttendance = await migrasiAttendance(dryRun, pelacak)
    const statProduct = await migrasiProduct(dryRun, pelacak)
    const { statPhotoUrl, statFieldValues } = await migrasiVisitActivity(dryRun, pelacak)

    const sumber = [
        ['Attendance (clock_in/clock_out photo_url)', 'attendance', statAttendance],
        ['Product (photo_url)', 'product', statProduct],
        ['VisitActivity (photo_url legacy)', 'visit-activity:photo_url', statPhotoUrl],
        ['VisitActivity (field_values)', 'visit-activity:field_values', statFieldValues],
    ]

    let hasilBersihkan = null
    if (!dryRun) {
        hasilBersihkan = pelacak.bersihkan()
        // Gagal unlink diatribusikan ke sumber yang pertama merujuk path.
        for (const { sumber: s } of hasilBersihkan.gagal) {
            const entri = sumber.find(([, kunci]) => kunci === s)
            if (entri) entri[2].unlinkGagal += 1
        }
    }

    const total = (kunci) => sumber.reduce((n, [, , st]) => n + st[kunci], 0)

    console.log(`${dryRun ? '[DRY RUN] ' : ''}Laporan migrasi foto lama ke file gateway:`)
    for (const [label, , st] of sumber) {
        if (dryRun) {
            console.log(`  ${label}: ${st.kandidat} rujukan (${st.hilangDiDisk} hilang di disk lokal)`)
        } else {
            console.log(`  ${label}: ${st.kandidat} kandidat, ${st.migrated} migrated, ${st.failed} failed, ${st.unlinkGagal} unlink-gagal`)
        }
    }

    if (dryRun) {
        console.log(`  Total: ${total('kandidat')} rujukan (${total('hilangDiDisk')} hilang di disk lokal)`)
        console.log('Dry run -- tidak ada panggilan gateway, UPDATE, atau penghapusan file.')
    } else {
        console.log(`  Total: ${total('kandidat')} kandidat, ${total('migrated')} migrated, ${total('failed')} failed, ${total('unlinkGagal')} unlink-gagal`)
        console.log(`  File lokal: ${hasilBersihkan.dihapus} dihapus, ${hasilBersihkan.dipertahankan} dipertahankan (rujukan belum lengkap), ${hasilBersihkan.gagal.length} gagal dihapus`)
        if (total('failed') > 0 || hasilBersihkan.dipertahankan > 0) {
            console.log('Ada rujukan yang gagal -- perbaiki penyebabnya lalu jalankan ulang script (idempotent).')
        }
    }

    return 0
}

if (require.main === module) {
    main()
        .then((kode) => process.exit(kode))
        .catch((err) => {
            console.error('Migrasi gagal total:', err)
            process.exit(1)
        })
}

module.exports = {
    scanFieldValuesForLegacyPaths,
    buatPelacakFile,
    cekEnvGateway,
}
