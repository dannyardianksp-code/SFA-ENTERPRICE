'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { API_BASE_URL } from '@/app/utils/api-config'
import { getToken } from '@/app/utils/auth'

const PAGE_SIZE = 10

// Mirror mobile NooApprovalListScreen's FILTERS (src/modules/noo/screens/
// NooApprovalListScreen/index.tsx) -- same status options, same default.
const STATUS_FILTERS: { label: string; value: string | undefined }[] = [
    { label: 'Semua', value: undefined },
    { label: 'Menunggu Persetujuan', value: 'PENDING_APPROVAL' },
    { label: 'Ditolak', value: 'REJECTED' },
    { label: 'Sedang Sinkron', value: 'SYNCING' },
    { label: 'Sinkron Gagal', value: 'SYNC_FAILED' },
    { label: 'Dry Run', value: 'DRY_RUN' },
    { label: 'Tersinkron', value: 'SYNCED' },
]

// Mirror mobile NooStatusBadge's labels/colors (src/modules/noo/components/
// NooStatusBadge/index.tsx), translated to Tailwind badge classes.
const STATUS_BADGE: Record<string, { label: string; className: string }> = {
    PENDING_APPROVAL: { label: 'Menunggu Persetujuan', className: 'bg-amber-100 text-amber-700' },
    REJECTED: { label: 'Ditolak', className: 'bg-red-100 text-red-700' },
    SYNCING: { label: 'Sedang Sinkron', className: 'bg-blue-100 text-blue-700' },
    SYNC_FAILED: { label: 'Sinkron Gagal', className: 'bg-red-100 text-red-700' },
    DRY_RUN: { label: 'Dry Run', className: 'bg-amber-100 text-amber-700' },
    SYNCED: { label: 'Tersinkron', className: 'bg-green-100 text-green-700' },
}

export default function NooApprovalPage() {
    const [nooList, setNooList] = useState<any[]>([])
    const [search, setSearch] = useState('')
    const [statusFilter, setStatusFilter] = useState<string | undefined>('PENDING_APPROVAL')
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)
    const [page, setPage] = useState(1)

    const router = useRouter()

    useEffect(() => {
        const fetchNoo = async () => {
            setLoading(true)
            setError(null)

            const token = getToken()
            const query = statusFilter ? `?status=${statusFilter}` : ''

            const res = await fetch(`${API_BASE_URL}/noo${query}`, {
                headers: {
                    Authorization: `Bearer ${token}`
                }
            })

            if (!res.ok) {
                const err = await res.json().catch(() => ({}))
                setError(err.message || 'Gagal memuat antrean New Outlet Order.')
                setNooList([])
                setLoading(false)
                return
            }

            const data = await res.json()

            setNooList(data)
            setLoading(false)
        }

        fetchNoo()
    }, [statusFilter])

    const filteredNoo = nooList.filter((n: any) =>
        n.name.toLowerCase().includes(search.toLowerCase())
    )

    const totalPages = Math.max(1, Math.ceil(filteredNoo.length / PAGE_SIZE))
    const halamanAman = Math.min(page, totalPages)
    const nooHalamanIni = filteredNoo.slice(
        (halamanAman - 1) * PAGE_SIZE,
        halamanAman * PAGE_SIZE
    )

    return (
        <div className="p-6">
            <div className="mb-8">
                <h1 className="text-4xl font-bold text-black">
                    🏬 Approval New Outlet Order
                </h1>
            </div>

            <div className="flex flex-col md:flex-row gap-4 mb-6">
                <input
                    type="text"
                    placeholder="🔍 Cari toko..."
                    value={search}
                    onChange={(e) => {
                        setSearch(e.target.value)
                        setPage(1)
                    }}
                    className="flex-1 bg-white rounded-2xl p-4 shadow"
                />
            </div>

            <div className="flex flex-wrap gap-2 mb-6">
                {STATUS_FILTERS.map((filter) => (
                    <button
                        key={filter.label}
                        onClick={() => {
                            setStatusFilter(filter.value)
                            setPage(1)
                        }}
                        className={`px-4 py-2 rounded-2xl text-sm font-semibold shadow ${
                            filter.value === statusFilter
                                ? 'bg-blue-600 text-white'
                                : 'bg-white text-slate-700'
                        }`}
                    >
                        {filter.label}
                    </button>
                ))}
            </div>

            {error && (
                <div className="bg-red-50 text-red-700 rounded-2xl p-4 mb-6 shadow">
                    {error}
                </div>
            )}

            <div className="bg-white rounded-3xl shadow-lg overflow-hidden">
                <table className="w-full text-left">
                    <thead className="bg-slate-50 border-b border-slate-200">
                        <tr>
                            <th className="p-4 text-sm font-semibold text-slate-500">Toko</th>
                            <th className="p-4 text-sm font-semibold text-slate-500">Diajukan Oleh</th>
                            <th className="p-4 text-sm font-semibold text-slate-500">Channel</th>
                            <th className="p-4 text-sm font-semibold text-slate-500">Status</th>
                            <th className="p-4 text-sm font-semibold text-slate-500">Tanggal Diajukan</th>
                        </tr>
                    </thead>

                    <tbody>
                        {!loading && nooHalamanIni.map((n: any) => {
                            const badge = STATUS_BADGE[n.sap_sync_status] ?? {
                                label: n.sap_sync_status,
                                className: 'bg-slate-100 text-slate-500',
                            }

                            return (
                                <tr
                                    key={n.id}
                                    onClick={() => router.push(`/noo/${n.id}`)}
                                    className="border-b border-slate-100 hover:bg-slate-50 cursor-pointer"
                                >
                                    <td className="p-4 font-semibold text-slate-900">🏪 {n.name}</td>
                                    <td className="p-4 text-slate-600">{n.NooSubmittedBy?.name || '-'}</td>
                                    <td className="p-4 text-slate-600">{n.Channel?.name || '-'}</td>
                                    <td className="p-4">
                                        <span className={`px-3 py-1.5 rounded-full text-xs font-semibold ${badge.className}`}>
                                            {badge.label}
                                        </span>
                                    </td>
                                    <td className="p-4 text-slate-600">
                                        {n.noo_submitted_at
                                            ? new Date(n.noo_submitted_at).toLocaleDateString('id-ID')
                                            : '-'}
                                    </td>
                                </tr>
                            )
                        })}
                    </tbody>
                </table>

                {loading && (
                    <p className="text-center text-slate-400 p-6">Memuat...</p>
                )}

                {!loading && !error && nooHalamanIni.length === 0 && (
                    <p className="text-center text-slate-400 p-6">Belum ada pengajuan outlet.</p>
                )}

                {totalPages > 1 && (
                    <div className="flex items-center justify-between p-4 border-t border-slate-200">
                        <span className="text-sm text-slate-500">
                            Halaman {halamanAman} dari {totalPages} ({filteredNoo.length} pengajuan)
                        </span>

                        <div className="flex gap-2">
                            <button
                                onClick={() => setPage(halamanAman - 1)}
                                disabled={halamanAman <= 1}
                                className="border border-slate-300 disabled:opacity-40 px-4 py-2 rounded-xl text-sm"
                            >
                                ‹ Sebelumnya
                            </button>

                            <button
                                onClick={() => setPage(halamanAman + 1)}
                                disabled={halamanAman >= totalPages}
                                className="border border-slate-300 disabled:opacity-40 px-4 py-2 rounded-xl text-sm"
                            >
                                Berikutnya ›
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    )
}
