'use client'

import { useEffect, useState } from 'react'
import { API_BASE_URL, resolvePhotoUrl } from '@/app/utils/api-config'
import { exportToExcel, LINK_FOTO_CATATAN } from '@/app/utils/export-excel'

const pad2 = (n: number) => String(n).padStart(2, '0')

// Default halaman ini HARI INI saja, bukan sebulan penuh -- kalau mau
// rentang lebih lebar (mis. sebulan), tinggal ganti lewat filter
// tanggal di bawah.
const hariIni = () => {
    const d = new Date()
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

const PAGE_SIZE = 10

export default function AttendanceReportPage() {

    const [attendances, setAttendances] = useState<any[]>([])
    const [users, setUsers] = useState<any[]>([])
    const [areas, setAreas] = useState<any[]>([])

    const [dateFrom, setDateFrom] = useState(hariIni())
    const [dateTo, setDateTo] = useState(hariIni())
    const [areaFilter, setAreaFilter] = useState('ALL')
    const [salesFilter, setSalesFilter] = useState('ALL')

    const [loading, setLoading] = useState(false)
    const [page, setPage] = useState(1)
    // Preview foto di dialog (bukan <a href target=_blank>) -- URL gateway
    // kesimpan dengan Content-Disposition: attachment, jadi navigasi
    // langsung ke-trigger download paksa. <img> di dalam halaman tidak
    // kena disposition itu.
    const [previewFoto, setPreviewFoto] = useState<string | null>(null)

    // ======================
    // FETCH
    // ======================
    const fetchData = async () => {

        setLoading(true)

        const token = localStorage.getItem('token')

        const params = new URLSearchParams()
        if (dateFrom) params.append('from', dateFrom)
        if (dateTo) params.append('to', dateTo)

        const [attRes, uRes, arRes] = await Promise.all([

            fetch(`${API_BASE_URL}/attendances?${params.toString()}`, {
                headers: { Authorization: `Bearer ${token}` }
            }),

            fetch(`${API_BASE_URL}/users`, {
                headers: { Authorization: `Bearer ${token}` }
            }),

            fetch(`${API_BASE_URL}/areas`, {
                headers: { Authorization: `Bearer ${token}` }
            })

        ])

        const attData = await attRes.json()
        const uData = await uRes.json()
        const arData = await arRes.json()

        setAttendances(Array.isArray(attData) ? attData : [])
        setUsers(Array.isArray(uData) ? uData : [])

        const daftarArea = Array.isArray(arData) ? arData : []
        setAreas(daftarArea)

        // Role terbatas cuma dapat 1 area dari /areas (lihat area.routes.js) --
        // opsi "Semua Area" jadi tidak berguna (sama saja dengan area
        // satu-satunya itu), jadi langsung pilihkan area itu daripada
        // nampilin "Semua Area" yang menyesatkan.
        if (daftarArea.length === 1) {
            setAreaFilter(String(daftarArea[0].id))
        }

        setPage(1)
        setLoading(false)
    }

    useEffect(() => {
        fetchData()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // user_id -> daftar area_id -- pakai AssignedAreas (bisa lebih dari
    // satu, dari GET /users) kalau ada, baru fallback ke area_id legacy
    // kalau user itu belum pernah di-assign lewat AssignedAreas sama
    // sekali. Tanpa ini, user yang pegang >1 area (ada 5 user begini)
    // tidak pernah cocok filter area manapun selain "Semua Area".
    const areasByUserId = new Map(
        users.map((u: any) => [
            u.id,
            u.AssignedAreas?.length
                ? u.AssignedAreas.map((ar: any) => ar.id)
                : (u.area_id ? [u.area_id] : [])
        ])
    )

    // user_id -> timezone IANA areanya (WIB/WITA/WIT) -- dipakai nampilin
    // Clock In/Out & Tanggal sesuai jam SETEMPAT pegawai, bukan dipaksa
    // WIB. Area pertama yang di-assign yang dipakai kalau user punya
    // lebih dari satu (jarang beda zona waktu sekaligus); 'Asia/Jakarta'
    // kalau area user tidak ditemukan sama sekali (akun tanpa area).
    const timezoneByAreaId = new Map(areas.map((ar: any) => [ar.id, ar.timezone || 'Asia/Jakarta']))

    const timezoneByUserId = new Map(
        users.map((u: any) => {
            const areaId = u.AssignedAreas?.[0]?.id ?? u.area_id
            return [u.id, timezoneByAreaId.get(areaId) || 'Asia/Jakarta']
        })
    )

    const TIMEZONE_LABEL: Record<string, string> = {
        'Asia/Jakarta': 'WIB',
        'Asia/Makassar': 'WITA',
        'Asia/Jayapura': 'WIT',
    }

    // ======================
    // FILTER (sales/area di client, tanggal sudah difilter server)
    // ======================
    const filtered = attendances.filter((a: any) => {

        const matchSales =
            salesFilter === 'ALL' || String(a.user_id) === salesFilter

        const matchArea =
            areaFilter === 'ALL' ||
            (areasByUserId.get(a.User?.id) || []).map(String).includes(areaFilter)

        return matchSales && matchArea

    })

    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
    const halamanAman = Math.min(page, totalPages)
    const attendancesHalamanIni = filtered.slice(
        (halamanAman - 1) * PAGE_SIZE,
        halamanAman * PAGE_SIZE
    )

    // ======================
    // UI HELPERS
    // ======================
    // tz WAJIB diisi eksplisit (timezone area pegawai ybs) -- dulu jam()
    // tidak di-pin timezone sama sekali (ikut jam browser/laptop admin
    // yang buka report, bisa beda-beda), dan formatTanggal dipaksa
    // 'Asia/Jakarta' buat semua orang walau pegawainya di WITA/WIT.
    const jam = (iso: string | null, tz: string) =>
        iso ? new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: tz }) : '-'

    // Format sama dipakai buat kolom Tanggal (a.tanggal, DATEONLY
    // "YYYY-MM-DD") dan Tanggal Out (dari clock_out_time, timestamp ISO)
    // -- keduanya harus tampil dengan format yang sama persis.
    const formatTanggal = (nilai: string | null, tz: string) =>
        nilai
            ? new Date(nilai).toLocaleDateString('id-ID', { timeZone: tz })
            : '-'

    // Tanggal Out kolom terpisah -- checkOut bisa menutup absen masuk
    // dari HARI SEBELUMNYA (kasus "belum absen pulang" -- checkOut
    // menutup absen terlama yang masih terbuka, bukan cuma milik
    // tanggal baris ini), jadi tanggal pulang tidak selalu sama dengan
    // kolom Tanggal (yang itu tanggal absen masuk). Sama fungsi format
    // dengan kolom Tanggal (formatTanggal) supaya tampilannya identik.

    // ======================
    // EXPORT EXCEL
    // ======================
    // Sama pola dengan Report Visit/Activity -- ekspor `filtered`.
    // Lat/long checkin & checkout ikut diekspor mentah (bukan tombol
    // Map yang tidak berarti apa-apa di Excel).
    const handleExport = () => {

        const rows = filtered.map((a: any, i: number) => {

            const tz = timezoneByUserId.get(a.User?.id) || 'Asia/Jakarta'

            return {
                'No': i + 1,
                'Sales': a.User?.name || '-',
                'Zona Waktu': TIMEZONE_LABEL[tz] || tz,
                'Tanggal': formatTanggal(a.tanggal, tz),
                'Clock In': jam(a.clock_in_time, tz),
                'Tanggal Out': formatTanggal(a.clock_out_time, tz),
                'Clock Out': a.clock_out_time ? jam(a.clock_out_time, tz) : 'Belum pulang',
                'Latitude Masuk': a.clock_in_latitude ?? '-',
                'Longitude Masuk': a.clock_in_longitude ?? '-',
                'Latitude Pulang': a.clock_out_latitude ?? '-',
                'Longitude Pulang': a.clock_out_longitude ?? '-',
                'Foto Masuk': resolvePhotoUrl(a.clock_in_photo_url) ?? '-',
                'Foto Pulang': resolvePhotoUrl(a.clock_out_photo_url) ?? '-'
            }

        })

        exportToExcel(
            `report-absen_${dateFrom}_${dateTo}`,
            'Absen',
            rows,
            // Link foto = signed URL dari file gateway, kedaluwarsa ~1 jam.
            { catatanLink: LINK_FOTO_CATATAN }
        )

    }

    // ======================
    // RENDER
    // ======================
    return (

        <div style={{
            padding: 20,
            background: '#f4f6fb',
            minHeight: '100vh',
            fontFamily: 'sans-serif'
        }}>

            {/* HEADER */}
            <div style={{
                background: 'linear-gradient(135deg,#7c3aed,#2563eb)',
                color: 'white',
                padding: 20,
                borderRadius: 16,
                marginBottom: 15
            }}>
                <h1 style={{ margin: 0 }}>🕐 Attendance History</h1>
                <p style={{ margin: 0, opacity: 0.8 }}>
                    Riwayat absen 
                </p>
            </div>

            {/* FILTER CARD */}
            <div style={{
                background: 'white',
                padding: 15,
                borderRadius: 16,
                marginBottom: 15,
                display: 'flex',
                gap: 10,
                flexWrap: 'wrap',
                boxShadow: '0 5px 15px rgba(0,0,0,0.05)'
            }}>

                <div>
                    <label style={{ fontSize: 12, color: '#6b7280', display: 'block' }}>
                        Dari Tanggal
                    </label>
                    <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
                </div>

                <div>
                    <label style={{ fontSize: 12, color: '#6b7280', display: 'block' }}>
                        Sampai Tanggal
                    </label>
                    <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} />
                </div>

                <div>
                    <label style={{ fontSize: 12, color: '#6b7280', display: 'block' }}>
                        Area
                    </label>
                    <select value={areaFilter} onChange={e => { setAreaFilter(e.target.value); setPage(1) }}>
                        {areas.length > 1 && <option value="ALL">Semua Area</option>}
                        {areas.map((a: any) => (
                            <option key={a.id} value={a.id}>{a.name}</option>
                        ))}
                    </select>
                </div>

                <div>
                    <label style={{ fontSize: 12, color: '#6b7280', display: 'block' }}>
                        Nama Sales
                    </label>
                    <select value={salesFilter} onChange={e => { setSalesFilter(e.target.value); setPage(1) }}>
                        <option value="ALL">Semua Sales</option>
                        {users.map((u: any) => (
                            <option key={u.id} value={u.id}>{u.name}</option>
                        ))}
                    </select>
                </div>

                <button onClick={fetchData} style={{ alignSelf: 'flex-end' }}>
                    🔄 Refresh
                </button>

                <button
                    onClick={handleExport}
                    style={{
                        alignSelf: 'flex-end',
                        background: '#16a34a',
                        color: 'white',
                        border: 'none',
                        padding: '8px 16px',
                        borderRadius: 8,
                        fontWeight: 600,
                        cursor: 'pointer'
                    }}
                >
                    📥 Export Excel
                </button>

            </div>

            {/* LOADING */}
            {loading && (
                <div style={{ marginBottom: 10 }}>
                    Loading data...
                </div>
            )}

            {/* TABLE WRAPPER */}
            <div style={{
                background: 'white',
                borderRadius: 16,
                overflow: 'hidden',
                boxShadow: '0 5px 20px rgba(0,0,0,0.05)'
            }}>

                <table style={{
                    width: '100%',
                    borderCollapse: 'collapse'
                }}>

                    <thead style={{
                        background: '#f9fafb'
                    }}>
                        <tr>
                            {[
                                'No',
                                'Sales',
                                'Tanggal',
                                'Clock In',
                                'Tanggal Out',
                                'Clock Out',
                                'Map Masuk',
                                'Map Pulang',
                                'Foto Masuk',
                                'Foto Pulang'
                            ].map((h) => (
                                <th
                                    key={h}
                                    style={{
                                        textAlign: 'left',
                                        padding: 12,
                                        fontSize: 13,
                                        color: '#6b7280'
                                    }}
                                >
                                    {h}
                                </th>
                            ))}
                        </tr>
                    </thead>

                    <tbody>

                        {attendancesHalamanIni.length === 0 && (
                            <tr>
                                <td colSpan={10} style={{
                                    padding: 20,
                                    textAlign: 'center',
                                    color: '#9ca3af'
                                }}>
                                    No attendance found
                                </td>
                            </tr>
                        )}

                        {attendancesHalamanIni.map((a: any, i: number) => {

                            const tz = timezoneByUserId.get(a.User?.id) || 'Asia/Jakarta'

                            return (

                            <tr
                                key={a.id}
                                style={{ borderTop: '1px solid #eee' }}
                            >

                                <td style={{ padding: 12 }}>{i + 1}</td>

                                <td style={{ padding: 12 }}>
                                    {a.User?.name || '-'}
                                    <span style={{
                                        marginLeft: 8,
                                        padding: '2px 8px',
                                        borderRadius: 20,
                                        fontSize: 11,
                                        fontWeight: 600,
                                        background: '#eef2ff',
                                        color: '#4338ca'
                                    }}>
                                        {TIMEZONE_LABEL[tz] || tz}
                                    </span>
                                </td>

                                <td style={{ padding: 12 }}>
                                    {formatTanggal(a.tanggal, tz)}
                                </td>

                                <td style={{ padding: 12 }}>
                                    {jam(a.clock_in_time, tz)}
                                </td>

                                <td style={{ padding: 12 }}>
                                    {formatTanggal(a.clock_out_time, tz)}
                                </td>

                                <td style={{ padding: 12 }}>
                                    {a.clock_out_time ? jam(a.clock_out_time, tz) : (
                                        <span style={{
                                            padding: '4px 10px',
                                            borderRadius: 20,
                                            fontSize: 12,
                                            background: '#fffbeb',
                                            color: '#b45309'
                                        }}>
                                            Belum pulang
                                        </span>
                                    )}
                                </td>

                                <td style={{ padding: 12 }}>
                                    {a.clock_in_latitude && a.clock_in_longitude ? (
                                        <button
                                            onClick={() =>
                                                window.open(
                                                    `https://www.google.com/maps?q=${a.clock_in_latitude},${a.clock_in_longitude}`,
                                                    '_blank'
                                                )
                                            }
                                            style={{
                                                background: '#10b981',
                                                color: 'white',
                                                border: 'none',
                                                padding: '6px 10px',
                                                borderRadius: 8
                                            }}
                                        >
                                            Map
                                        </button>
                                    ) : '-'}
                                </td>

                                <td style={{ padding: 12 }}>
                                    {a.clock_out_latitude && a.clock_out_longitude ? (
                                        <button
                                            onClick={() =>
                                                window.open(
                                                    `https://www.google.com/maps?q=${a.clock_out_latitude},${a.clock_out_longitude}`,
                                                    '_blank'
                                                )
                                            }
                                            style={{
                                                background: '#2563eb',
                                                color: 'white',
                                                border: 'none',
                                                padding: '6px 10px',
                                                borderRadius: 8
                                            }}
                                        >
                                            Map
                                        </button>
                                    ) : '-'}
                                </td>

                                <td style={{ padding: 12 }}>
                                    {a.clock_in_photo_url ? (
                                        <button
                                            type="button"
                                            onClick={() => setPreviewFoto(resolvePhotoUrl(a.clock_in_photo_url))}
                                            style={{ padding: 0, border: 'none', background: 'none', cursor: 'pointer' }}
                                        >
                                            <img
                                                src={resolvePhotoUrl(a.clock_in_photo_url) ?? undefined}
                                                alt="Foto absen masuk"
                                                style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 8 }}
                                            />
                                        </button>
                                    ) : '-'}
                                </td>

                                <td style={{ padding: 12 }}>
                                    {a.clock_out_photo_url ? (
                                        <button
                                            type="button"
                                            onClick={() => setPreviewFoto(resolvePhotoUrl(a.clock_out_photo_url))}
                                            style={{ padding: 0, border: 'none', background: 'none', cursor: 'pointer' }}
                                        >
                                            <img
                                                src={resolvePhotoUrl(a.clock_out_photo_url) ?? undefined}
                                                alt="Foto absen pulang"
                                                style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 8 }}
                                            />
                                        </button>
                                    ) : '-'}
                                </td>

                            </tr>

                            )

                        })}

                    </tbody>

                </table>

                {totalPages > 1 && (
                    <div style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: 15,
                        borderTop: '1px solid #eee'
                    }}>
                        <span style={{ fontSize: 13, color: '#6b7280' }}>
                            Halaman {halamanAman} dari {totalPages} ({filtered.length} data)
                        </span>

                        <div style={{ display: 'flex', gap: 8 }}>
                            <button
                                onClick={() => setPage(halamanAman - 1)}
                                disabled={halamanAman <= 1}
                                style={{
                                    padding: '8px 16px',
                                    borderRadius: 8,
                                    border: '1px solid #d1d5db',
                                    background: 'white',
                                    opacity: halamanAman <= 1 ? 0.4 : 1,
                                    cursor: halamanAman <= 1 ? 'default' : 'pointer'
                                }}
                            >
                                ‹ Sebelumnya
                            </button>

                            <button
                                onClick={() => setPage(halamanAman + 1)}
                                disabled={halamanAman >= totalPages}
                                style={{
                                    padding: '8px 16px',
                                    borderRadius: 8,
                                    border: '1px solid #d1d5db',
                                    background: 'white',
                                    opacity: halamanAman >= totalPages ? 0.4 : 1,
                                    cursor: halamanAman >= totalPages ? 'default' : 'pointer'
                                }}
                            >
                                Berikutnya ›
                            </button>
                        </div>
                    </div>
                )}

            </div>

            {previewFoto && (
                <div
                    onClick={() => setPreviewFoto(null)}
                    style={{
                        position: 'fixed',
                        inset: 0,
                        background: 'rgba(0,0,0,0.8)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        zIndex: 50,
                        cursor: 'zoom-out'
                    }}
                >
                    <img
                        src={previewFoto}
                        alt="Preview foto absen"
                        style={{ maxWidth: '90vw', maxHeight: '90vh', borderRadius: 12 }}
                    />
                </div>
            )}

        </div>
    )
}
