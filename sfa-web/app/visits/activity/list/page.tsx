'use client'

import { useEffect, useState } from 'react'
import { API_BASE_URL, resolvePhotoUrl } from '@/app/utils/api-config'
import { exportToExcel, LINK_FOTO_CATATAN } from '@/app/utils/export-excel'
import MultiSelectFilter from '@/app/components/MultiSelectFilter'

const PAGE_SIZE = 10

const pad2 = (n: number) => String(n).padStart(2, '0')

// Default filter tanggal = hari ini saja ("YYYY-MM-DD") -- supaya baris
// yang langsung dirender pas pertama buka halaman tidak berat (fetch
// tetap ambil semua, filter tanggal cuma di client -- lihat `filtered`
// di bawah).
const hariIni = () => {
    const d = new Date()
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export default function ActivityListPage() {

    const [role, setRole] = useState('')
    const [activities, setActivities] = useState<any[]>([])
    const [salesUsers, setSalesUsers] = useState<any[]>([])
    const [areas, setAreas] = useState<any[]>([])
    const [activityTypes, setActivityTypes] = useState<any[]>([])

    const [dateFrom, setDateFrom] = useState(hariIni())
    const [dateTo, setDateTo] = useState(hariIni())
    // Multi-pilih (model filter menu Customer) -- kosong = semua.
    const [areaFilter, setAreaFilter] = useState<number[]>([])
    const [salesFilter, setSalesFilter] = useState<number[]>([])
    const [activityFilter, setActivityFilter] = useState<number[]>([])
    const [product, setProduct] = useState('')
    const [page, setPage] = useState(1)

    const [loading, setLoading] = useState(false)
    // Preview foto di dialog (bukan <a href target=_blank>) -- URL gateway
    // kesimpan dengan Content-Disposition: attachment, jadi navigasi
    // langsung ke-trigger download paksa. <img> di dalam halaman tidak
    // kena disposition itu.
    const [previewFoto, setPreviewFoto] = useState<string | null>(null)

    // ======================
    // FETCH
    // ======================
    // Dropdown filter (sales/area/jenis activity) -- tidak bergantung
    // tanggal, cukup sekali ambil.
    const fetchFilterLists = async () => {

        const token = localStorage.getItem('token')

        const [uRes, arRes, tRes] = await Promise.all([

            fetch(`${API_BASE_URL}/users`, {
                headers: { Authorization: `Bearer ${token}` }
            }),

            fetch(`${API_BASE_URL}/areas`, {
                headers: { Authorization: `Bearer ${token}` }
            }),

            fetch(`${API_BASE_URL}/activities`, {
                headers: { Authorization: `Bearer ${token}` }
            })

        ])

        const uData = await uRes.json()
        const arData = await arRes.json()
        const tData = await tRes.json()

        setSalesUsers(Array.isArray(uData) ? uData : [])
        setActivityTypes(Array.isArray(tData) ? tData : [])
        setAreas(Array.isArray(arData) ? arData : [])
    }

    // Data activity -- SELALU kirim rentang tanggal ke backend (bukan cuma
    // filter tampilan). Tanpa ini, fetch narik SELURUH riwayat activity
    // (puluhan ribu baris, >15 detik, puluhan MB) tiap buka halaman,
    // walau yang ditampilkan cuma hari ini.
    const fetchActivities = async () => {

        setLoading(true)

        const token = localStorage.getItem('token')

        const params = new URLSearchParams()
        if (dateFrom) params.set('startDate', dateFrom)
        if (dateTo) params.set('endDate', dateTo)

        const aRes = await fetch(`${API_BASE_URL}/visit-activities?${params.toString()}`, {
            headers: { Authorization: `Bearer ${token}` }
        })

        const aData = await aRes.json()

        setActivities(Array.isArray(aData) ? aData : [])

        setLoading(false)
    }

    useEffect(() => {
        setRole(localStorage.getItem('role') || '')
        fetchFilterLists()
    }, [])

    useEffect(() => {
        fetchActivities()
    }, [dateFrom, dateTo])

    // user_id -> [area_id...], sama pola dengan Attendance -- area ada
    // di tabel users (bukan di visit-activities), dan sales bisa
    // di-assign ke LEBIH DARI SATU area (AssignedAreas). area_id cuma
    // fallback kalau belum ada assignment sama sekali.
    const areasByUserId = new Map(
        salesUsers.map((u: any) => [
            u.id,
            u.AssignedAreas?.length
                ? u.AssignedAreas.map((ar: any) => ar.id)
                : (u.area_id ? [u.area_id] : [])
        ])
    )

    /**
     * [{label, type, value}] untuk satu baris activity -- dipasangkan
     * dari Activity.FieldDefinitions (label/tipe) dengan field_values
     * (nilai, dikunci angka ATAU string tergantung sumbernya JS atau
     * JSON.parse). Dipakai bersama oleh filter pencarian, kolom Detail,
     * dan export Excel supaya ketiganya tidak pernah membaca field
     * dengan cara berbeda.
     *
     * HARUS didefinisikan SEBELUM `filtered` di bawah -- `filtered`
     * memanggilnya sinkron saat didefinisikan (activities.filter
     * langsung jalan tiap render), jadi kalau taruh di bawah kena
     * ReferenceError (temporal dead zone) begitu `activities` tidak
     * kosong lagi.
     */
    const fieldValuesArray = (a: any) => {

        const defs = a.Activity?.FieldDefinitions || []
        const values = a.field_values || {}

        return defs
            .slice()
            .sort((x: any, y: any) => x.display_order - y.display_order)
            .map((def: any) => ({
                label: def.label,
                type: def.field_type,
                value: values[def.id] ?? values[String(def.id)],
                // Cuma relevan buat PHOTO -- "CAMERA"/"GALLERY" kalau
                // ada, bukan field definition sungguhan (lihat
                // photo_source_<id> di backend). Visibility DIATUR di
                // tempat dipakai (role-gated), bukan di sini.
                source: values[`photo_source_${def.id}`] ?? values[`photo_source_${String(def.id)}`],
            }))
            .filter((f: any) => f.value !== undefined && f.value !== null && f.value !== '')

    }

    // ======================
    // FILTER (semua di client, sama pola dengan Report Visit)
    // ======================
    const filtered = activities.filter((a: any) => {

        const tanggal = a.created_at?.slice(0, 10)

        const matchDateFrom = !dateFrom || (tanggal && tanggal >= dateFrom)
        const matchDateTo = !dateTo || (tanggal && tanggal <= dateTo)

        const matchSales =
            salesFilter.length === 0 || salesFilter.includes(a.Visit?.User?.id)

        const matchArea =
            areaFilter.length === 0 ||
            (areasByUserId.get(a.Visit?.User?.id) || []).some((id: number) => areaFilter.includes(id))

        const matchActivity =
            activityFilter.length === 0 || activityFilter.includes(a.activity_id)

        // Field activity sekarang dinamis (lihat field_values +
        // Activity.FieldDefinitions) -- cari di SEMUA nilai field baris
        // ini, bukan cuma product_name yang sudah tidak mewakili semua
        // tipe activity lagi.
        const nilaiField = fieldValuesArray(a)
        const matchProduct =
            !product ||
            nilaiField.some(({ label, value }: any) =>
                label.toLowerCase().includes(product.toLowerCase()) ||
                String(value).toLowerCase().includes(product.toLowerCase())
            )

        return matchDateFrom && matchDateTo && matchSales && matchArea && matchActivity && matchProduct

    })

    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
    const halamanAman = Math.min(page, totalPages)
    const activitiesHalamanIni = filtered.slice(
        (halamanAman - 1) * PAGE_SIZE,
        halamanAman * PAGE_SIZE
    )

    // ======================
    // EXPORT EXCEL
    // ======================
    // Sama pola dengan Report Visit -- ekspor `filtered` (yang lagi
    // kelihatan di tabel), bukan `activities` mentah. Kolom field
    // sekarang dinamis: satu kolom per LABEL field yang benar-benar
    // muncul di baris yang diekspor (union semua activity yang
    // tercampur dalam satu laporan), bukan kolom tetap Qty/Harga/dst
    // yang cuma cocok buat sebagian activity.
    const handleExport = () => {

        // PHOTO ikut diekspor (dulu difilter keluar) -- value-nya diganti
        // jadi URL LENGKAP (resolvePhotoUrl) supaya exportToExcel
        // bisa mengenalinya sebagai link yang bisa diklik, sama seperti
        // href yang dipakai thumbnail di tabel.
        const semuaBaris = filtered.map((a: any) => ({
            activity: a,
            fields: fieldValuesArray(a).map((f: any) =>
                f.type === 'PHOTO' ? { ...f, value: resolvePhotoUrl(f.value) ?? '' } : f
            ),
        }))

        const labelUnik = Array.from(
            new Set(semuaBaris.flatMap(({ fields }) => fields.map((f: any) => f.label)))
        )

        const rows = semuaBaris.map(({ activity: a, fields }) => {

            const nilaiPerLabel = Object.fromEntries(fields.map((f: any) => [f.label, f.value]))

            const baris: Record<string, any> = {
                'ID': a.id,
                'Tanggal': new Date(a.created_at).toLocaleDateString('id-ID'),
                'Sales': a.Visit?.User?.name || '-',
                'Customer': a.Visit?.Customer?.name || '-',
                'Group': a.Visit?.Customer?.CustomerGroup?.name || '-',
                'Activity': a.Activity?.name || '-',
            }

            for (const label of labelUnik) {
                baris[label] = nilaiPerLabel[label] ?? ''
            }

            return baris

        })

        exportToExcel(
            `report-activity_${dateFrom}_${dateTo}`,
            'Activity',
            rows,
            // Link foto = signed URL dari file gateway, kedaluwarsa ~1 jam.
            { catatanLink: LINK_FOTO_CATATAN }
        )

    }

    const badge = (text: string) => (
        <span style={{
            padding: '4px 10px',
            borderRadius: 20,
            fontSize: 12,
            background: '#eef2ff',
            color: '#4338ca'
        }}>
            {text}
        </span>
    )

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
                background: 'linear-gradient(135deg,#2563eb,#06b6d4)',
                color: 'white',
                padding: 20,
                borderRadius: 16,
                marginBottom: 15
            }}>
                <h1 style={{ margin: 0 }}>📊 Activity History</h1>
                <p style={{ margin: 0, opacity: 0.8 }}>
                    Monitor semua aktivitas visit sales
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
                    <input type="date" value={dateFrom} onChange={e => { setDateFrom(e.target.value); setPage(1) }} />
                </div>

                <div>
                    <label style={{ fontSize: 12, color: '#6b7280', display: 'block' }}>
                        Sampai Tanggal
                    </label>
                    <input type="date" value={dateTo} onChange={e => { setDateTo(e.target.value); setPage(1) }} />
                </div>

                <div style={{ alignSelf: 'flex-end', display: 'flex', gap: 10, flexWrap: 'wrap' }}>

                    <MultiSelectFilter
                        icon="📍"
                        label="Area"
                        options={areas.map((a: any) => ({ id: a.id, label: `${a.code} -- ${a.name}` }))}
                        selected={areaFilter}
                        onChange={(ids) => { setAreaFilter(ids as number[]); setPage(1) }}
                        emptyText="Belum ada data area."
                    />

                    <MultiSelectFilter
                        icon="👤"
                        label="Sales"
                        options={salesUsers.map((u: any) => ({ id: u.id, label: u.name }))}
                        selected={salesFilter}
                        onChange={(ids) => { setSalesFilter(ids as number[]); setPage(1) }}
                        searchable
                        emptyText="Belum ada data sales."
                    />

                    <MultiSelectFilter
                        icon="📝"
                        label="Kegiatan"
                        options={activityTypes.map((t: any) => ({ id: t.id, label: t.name }))}
                        selected={activityFilter}
                        onChange={(ids) => { setActivityFilter(ids as number[]); setPage(1) }}
                        searchable
                        emptyText="Belum ada data kegiatan."
                    />

                </div>

                <div>
                    <label style={{ fontSize: 12, color: '#6b7280', display: 'block' }}>
                        Cari Isi Field
                    </label>
                    <input
                        placeholder="Cari di field apa saja..."
                        value={product}
                        onChange={e => { setProduct(e.target.value); setPage(1) }}
                    />
                </div>

                <button
                    onClick={fetchActivities}
                    style={{ alignSelf: 'flex-end' }}
                >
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

                <div style={{
                    overflowX: 'auto'
                }}>

                    <table style={{
                        width: '100%',
                        borderCollapse: 'collapse',
                        minWidth: 1200
                    }}>

                        <thead style={{
                            position: 'sticky',
                            top: 0,
                            background: '#f9fafb'
                        }}>
                            <tr>
                                {[
                                    'ID',
                                    'Date',
                                    'Sales',
                                    'Customer',
                                    'Group',
                                    'Activity',
                                    'Detail',
                                    'Photo'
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

                            {activitiesHalamanIni.length === 0 && (
                                <tr>
                                    <td colSpan={8} style={{
                                        padding: 20,
                                        textAlign: 'center',
                                        color: '#9ca3af'
                                    }}>
                                        No activity found
                                    </td>
                                </tr>
                            )}

                            {activitiesHalamanIni.map((a: any) => (
                                <tr
                                    key={a.id}
                                    style={{
                                        borderTop: '1px solid #eee',
                                        cursor: 'pointer'
                                    }}
                                >

                                    <td style={{ padding: 12 }}>{a.id}</td>

                                    <td style={{ padding: 12 }}>
                                        {new Date(a.created_at).toLocaleDateString('id-ID')}
                                    </td>

                                    <td style={{ padding: 12 }}>
                                        {badge(a.Visit?.User?.name || '-')}
                                    </td>

                                    <td style={{ padding: 12 }}>
                                        {badge(a.Visit?.Customer?.name || '-')}
                                    </td>

                                    <td style={{ padding: 12 }}>
                                        {a.Visit?.Customer?.CustomerGroup?.name || '-'}
                                    </td>

                                    <td style={{ padding: 12 }}>
                                        {badge(a.Activity?.name || '-')}
                                    </td>

                                    <td style={{ padding: 12, minWidth: 260 }}>
                                        {fieldValuesArray(a)
                                            .filter((f: any) => f.type !== 'PHOTO')
                                            .map((f: any) => (
                                                <div key={f.label} style={{ fontSize: 12.5 }}>
                                                    <span style={{ color: '#9ca3af' }}>{f.label}: </span>
                                                    <span>{String(f.value)}</span>
                                                </div>
                                            ))}
                                    </td>

                                    <td style={{ padding: 12 }}>
                                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                                            {fieldValuesArray(a)
                                                .filter((f: any) => f.type === 'PHOTO')
                                                .map((f: any) => (
                                                    <div key={f.label} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                                                        <button
                                                            type="button"
                                                            onClick={() => setPreviewFoto(resolvePhotoUrl(f.value))}
                                                            style={{ padding: 0, border: 'none', background: 'none', cursor: 'pointer' }}
                                                        >
                                                            <img
                                                                src={resolvePhotoUrl(f.value) ?? undefined}
                                                                style={{
                                                                    width: 40,
                                                                    height: 40,
                                                                    objectFit: 'cover',
                                                                    borderRadius: 8
                                                                }}
                                                            />
                                                        </button>
                                                        {/* Sumber foto -- info audit, ADMINISTRATOR saja */}
                                                        {role === 'ADMINISTRATOR' && f.source && (
                                                            <span style={{
                                                                fontSize: 9,
                                                                fontWeight: 700,
                                                                textTransform: 'uppercase',
                                                                color: '#64748b'
                                                            }}>
                                                                {f.source === 'GALLERY' ? 'Galeri' : 'Kamera'}
                                                            </span>
                                                        )}
                                                    </div>
                                                ))}
                                            {fieldValuesArray(a).filter((f: any) => f.type === 'PHOTO').length === 0 && '-'}
                                        </div>
                                    </td>

                                </tr>
                            ))}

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
                        alt="Preview foto activity"
                        style={{ maxWidth: '90vw', maxHeight: '90vh', borderRadius: 12 }}
                    />
                </div>
            )}

        </div>
    )
}
