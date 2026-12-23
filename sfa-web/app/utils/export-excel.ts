import ExcelJS from 'exceljs'

// Signed URL foto dari file gateway punya masa berlaku (~1 jam) --
// link di file Excel hasil export ikut kedaluwarsa.
export const LINK_FOTO_CATATAN =
    'Link foto berlaku sekitar 1 jam setelah export, buka segera. Untuk link baru, export ulang dari halaman ini.'

/**
 * Setiap object di `rows` jadi satu baris -- key dari object PERTAMA
 * dipakai sebagai urutan & judul kolom, jadi semua object di `rows`
 * harus punya key yang sama (susunan yang dipakai tiap halaman Report
 * di project ini: map array hasil filter jadi array object polos
 * sebelum manggil fungsi ini).
 */
export async function exportToExcel(

    filename: string,
    sheetName: string,
    rows: Record<string, string | number | null>[],
    opsi: {
        // Catatan di baris paling atas sheet, cuma ditampilkan kalau
        // ada sel yang berupa link (mis. link foto yang kedaluwarsa).
        catatanLink?: string
    } = {}

) {

    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet(sheetName)

    if (rows.length === 0) {

        sheet.addRow(['Tidak ada data untuk diekspor'])

    } else {

        const kolom = Object.keys(rows[0])

        const adaLink = rows.some((r) =>
            Object.values(r).some((v) => typeof v === 'string' && /^https?:\/\//.test(v))
        )
        const catatan = adaLink ? opsi.catatanLink : undefined

        // Baris catatan (kalau ada) di atas header, jadi header turun ke
        // baris 2 -- header ditulis manual, bukan lewat `header` di
        // sheet.columns (yang selalu menulis ke baris 1).
        if (catatan) {
            const barisCatatan = sheet.addRow([catatan])
            barisCatatan.font = { italic: true, color: { argb: 'FFB45309' } }
            if (kolom.length > 1) sheet.mergeCells(1, 1, 1, kolom.length)
        }

        // Lebar kolom dari ISI DATA juga, bukan cuma panjang judulnya --
        // sebelumnya "Catatan"/"Customer" yang judulnya pendek tapi
        // isinya panjang selalu kepotong, harus di-resize manual tiap
        // buka file. Link (hyperlink) dihitung dari teks tampilannya
        // ("Buka Link"), bukan dari panjang URL aslinya -- URL bisa
        // sangat panjang padahal yang kelihatan di sel cuma label pendek.
        sheet.columns = kolom.map((key) => {

            const panjangData = rows.map((r) => {
                const nilai = r[key]
                if (typeof nilai === 'string' && /^https?:\/\//.test(nilai)) {
                    return 'Buka Link'.length
                }
                return String(nilai ?? '').length
            })

            const lebarKonten = Math.max(key.length, ...panjangData)

            return {
                key,
                width: Math.min(Math.max(lebarKonten + 2, 12), 45)
            }

        })

        const barisHeader = sheet.addRow(kolom)
        barisHeader.font = { bold: true }

        // Dropdown filter bawaan Excel di baris header -- penerima file
        // bisa filter/sort langsung tanpa format ulang sendiri.
        sheet.autoFilter = {
            from: { row: barisHeader.number, column: 1 },
            to: { row: barisHeader.number, column: kolom.length }
        }

        // Nilai berupa URL (mis. link foto activity) dijadikan hyperlink
        // beneran yang bisa diklik -- bukan cuma teks biasa yang
        // kelihatan kayak link. ExcelJS TIDAK auto-deteksi ini sendiri;
        // nilai string polos tetap jadi teks mati walau isinya "http...".
        rows.forEach((row) => {

            const excelRow = sheet.addRow(row)

            kolom.forEach((key, i) => {
                const nilai = row[key]

                if (typeof nilai === 'string' && /^https?:\/\//.test(nilai)) {
                    const cell = excelRow.getCell(i + 1)
                    cell.value = { text: 'Buka Link', hyperlink: nilai }
                    cell.font = { color: { argb: 'FF2563EB' }, underline: true }
                }

            })

        })

    }

    const buffer = await workbook.xlsx.writeBuffer()

    const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    })

    const url = URL.createObjectURL(blob)

    const a = document.createElement('a')
    a.href = url
    a.download = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`

    document.body.appendChild(a)
    a.click()
    a.remove()

    URL.revokeObjectURL(url)

}
