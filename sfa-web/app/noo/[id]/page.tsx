'use client'

import { useEffect, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { API_BASE_URL, resolvePhotoUrl } from '@/app/utils/api-config'
import { getToken } from '@/app/utils/auth'

// Mirror mobile NooStatusBadge's labels/colors (same copy used by
// app/noo/page.tsx's STATUS_BADGE).
const STATUS_BADGE: Record<string, { label: string; className: string }> = {
    PENDING_APPROVAL: { label: 'Menunggu Persetujuan', className: 'bg-amber-100 text-amber-700' },
    REJECTED: { label: 'Ditolak', className: 'bg-red-100 text-red-700' },
    SYNCING: { label: 'Sedang Sinkron', className: 'bg-blue-100 text-blue-700' },
    SYNC_FAILED: { label: 'Sinkron Gagal', className: 'bg-red-100 text-red-700' },
    DRY_RUN: { label: 'Dry Run', className: 'bg-amber-100 text-amber-700' },
    SYNCED: { label: 'Tersinkron', className: 'bg-green-100 text-green-700' },
}

// Mirror mobile NooDetailScreen's local SUB_GROUP_LABELS/PKP_STATUS_LABELS.
const SUB_GROUP_LABELS: Record<string, string> = {
    RITEL: 'Ritel',
    GROSIR: 'Grosir',
    N_USER: 'N User',
    NKA: 'NKA',
    LKA: 'LKA',
}

const PKP_STATUS_LABELS: Record<string, string> = {
    PKP: 'PKP',
    NON_PKP: 'NON PKP',
}

// Status di mana NOO sudah diputuskan (disetujui) -- credit/commitment limit
// baru relevan & terisi di backend setelah titik ini (mirror mobile
// NooDetailScreen's DECIDED_STATUSES). PENDING_APPROVAL sengaja TIDAK
// termasuk: limit-nya ditampilkan lewat input, bukan baris read-only.
const DECIDED_STATUSES = ['SYNCING', 'SYNC_FAILED', 'DRY_RUN', 'SYNCED']

// Ported logic (not imported -- mobile and web are separate apps) from
// mobile's parseLimit, read-only reference at
// D:/PROJECT1/SFA/mobile/src/modules/noo/utils/noo-form.util.ts. String
// kosong = default 0 (sengaja, bukan input tidak valid). Pemisah ribuan
// ala Indonesia ("." atau ",") diterima selama konsisten mengelompokkan 3
// digit -- selain itu (huruf, minus, campuran pemisah, pengelompokan
// ganjil) dianggap tidak valid (null) supaya nilai mentah yang salah
// ketik tidak diam-diam terkirim sebagai angka yang salah ke SAP. Dipakai
// dengan <input type="text"> (BUKAN type="number"): browser native
// number input diam-diam membuang titik/koma pemisah ribuan sebelum
// React sempat membacanya.
function parseLimit(raw: string): number | null {
    const trimmed = raw.trim()

    if (trimmed === '') return 0

    if (/^\d+$/.test(trimmed)) return Number(trimmed)

    if (/^\d{1,3}(\.\d{3})+$/.test(trimmed)) {
        return Number(trimmed.replace(/\./g, ''))
    }

    if (/^\d{1,3}(,\d{3})+$/.test(trimmed)) {
        return Number(trimmed.replace(/,/g, ''))
    }

    return null
}

function InfoRow({ label, value }: { label: string; value: string | null | undefined }) {
    if (!value) return null

    return (
        <div className="flex justify-between py-2 border-b border-slate-100 last:border-0">
            <span className="text-slate-500">{label}</span>
            <span className="font-medium text-slate-900 text-right max-w-[60%]">{value}</span>
        </div>
    )
}

export default function NooDetailPage() {
    const params = useParams()
    const router = useRouter()

    const [noo, setNoo] = useState<any>(null)
    const [loading, setLoading] = useState(true)
    const [notFound, setNotFound] = useState(false)
    const [loadErrorMessage, setLoadErrorMessage] = useState<string | null>(null)

    const [creditLine, setCreditLine] = useState('')
    const [debtLine, setDebtLine] = useState('')
    const [creditLineError, setCreditLineError] = useState<string | null>(null)
    const [debtLineError, setDebtLineError] = useState<string | null>(null)

    const [showRejectInput, setShowRejectInput] = useState(false)
    const [reason, setReason] = useState('')

    const [deciding, setDeciding] = useState(false)
    const [activeAction, setActiveAction] = useState<'approve' | 'reject' | null>(null)
    const [decideError, setDecideError] = useState<string | null>(null)
    const [sapSyncResult, setSapSyncResult] = useState<any>(null)

    const [retrying, setRetrying] = useState(false)
    const [retryError, setRetryError] = useState<string | null>(null)

    const fetchNoo = async () => {
        const token = getToken()

        const res = await fetch(`${API_BASE_URL}/noo/${params.id}`, {
            headers: { Authorization: `Bearer ${token}` }
        })

        if (!res.ok) {
            // Hanya 404 ASLI yang dianggap "tidak ditemukan" -- status lain
            // (401/403/500/dll) dapat pesan sendiri supaya tidak menyesatkan
            // (bundled minor review).
            if (res.status === 404) {
                setNotFound(true)
            } else {
                const data = await res.json().catch(() => ({}))
                setLoadErrorMessage(data.message || 'Gagal memuat data.')
            }
            setLoading(false)
            return
        }

        const data = await res.json()

        setNoo(data)
        setNotFound(false)
        setLoadErrorMessage(null)
        setLoading(false)
    }

    useEffect(() => {
        if (params.id) {
            // fetchNoo() bisa throw (network gagal/JSON rusak) -- tanpa catch
            // di sini exception propagate tak tertangani dan "Loading..."
            // nyangkut selamanya karena setLoading(false) tak pernah
            // terpanggil (Important 1 review).
            fetchNoo().catch(() => {
                setLoadErrorMessage('Gagal memuat data, periksa koneksi.')
                setLoading(false)
            })
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [params.id])

    // Dipakai KEDUA jalur decide (409 ATAUPUN sukses) untuk memuat ulang
    // baris sebelum tombol approve/reject dibuka lagi -- fetchNoo() sendiri
    // bisa throw (network gagal/JSON rusak), dan kegagalan itu TIDAK BOLEH
    // membiarkan tombol diam-diam aktif lagi dengan data basi tanpa pesan
    // apa pun (Important 1 review).
    const reloadAfterDecide = async () => {
        try {
            await fetchNoo()
        } catch {
            // Jangan timpa pesan error decide yang lebih spesifik (mis. pesan
            // backend asli untuk status >= 500) kalau sudah ada yang di-set
            // sebelum reload ini dipanggil (Important 1 review).
            setDecideError((prev) => prev ?? 'Gagal memuat ulang, muat ulang halaman.')
        }
    }

    const handleApprove = async () => {
        const parsedCreditLine = parseLimit(creditLine)
        const parsedDebtLine = parseLimit(debtLine)

        setCreditLineError(parsedCreditLine === null ? 'Format angka tidak valid' : null)
        setDebtLineError(parsedDebtLine === null ? 'Format angka tidak valid' : null)

        if (parsedCreditLine === null || parsedDebtLine === null) return

        // Disable keduanya (Setujui & Kirim Penolakan berbagi `deciding`)
        // SEBELUM request berangkat -- mencegah klik dobel (brief Step 3).
        // Dibersihkan di `finally`, SETELAH reloadAfterDecide selesai --
        // bukan segera sesudah response decide -- supaya tombol tidak
        // sempat aktif lagi dengan `noo` yang masih status lama selama
        // GET /noo/:id berjalan (Important 1 review).
        setDeciding(true)
        setActiveAction('approve')
        setDecideError(null)

        try {

            let res: Response
            let data: any

            try {
                const token = getToken()

                res = await fetch(`${API_BASE_URL}/noo/${params.id}/decide`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`
                    },
                    body: JSON.stringify({
                        action: 'APPROVE',
                        credit_line: parsedCreditLine,
                        debt_line: parsedDebtLine,
                    })
                })

                data = await res.json().catch(() => ({}))
            } catch {
                // fetch() sendiri gagal (koneksi putus) atau response bukan
                // JSON sama sekali -- hasil sebenarnya tidak diketahui, backend
                // mungkin sudah memproses approve (SAP call sinkron sampai
                // ~75 detik). Muat ulang supaya UI tidak diam dengan data basi
                // (Important 1 review).
                setDecideError('Hasil tidak diketahui (koneksi terputus) -- data dimuat ulang, periksa status.')
                await reloadAfterDecide()
                return
            }

            if (!res.ok) {
                if (res.status === 409) {
                    // NOO ini sudah diputuskan di tempat lain di antara load
                    // dan klik -- muat ulang supaya sap_sync_status
                    // ter-update (tidak lagi PENDING_APPROVAL -> tombol
                    // approve/reject hilang dengan sendirinya lewat
                    // `decidable` di bawah).
                    await reloadAfterDecide()
                    return
                }

                // Pesan backend ASLI (mis. "channel belum dipetakan ke SAP,
                // hubungi admin" dari resolveSapRefs) ditampilkan apa adanya
                // -- BUKAN diganti pesan generik.
                setDecideError(data.message || 'Gagal memproses persetujuan.')

                // Untuk >= 500, safety-net backend sendiri bisa saja sudah
                // memindahkan baris ke SYNC_FAILED selama approve berjalan --
                // muat ulang supaya UI tidak nyangkut di PENDING_APPROVAL basi
                // (Important 1 review).
                if (res.status >= 500) {
                    await reloadAfterDecide()
                }
                return
            }

            setSapSyncResult(data.sapSync)
            await reloadAfterDecide()

        } finally {
            setDeciding(false)
            setActiveAction(null)
        }
    }

    const handleReject = async () => {
        if (!reason.trim()) {
            setDecideError('Alasan penolakan wajib diisi.')
            return
        }

        setDeciding(true)
        setActiveAction('reject')
        setDecideError(null)

        try {

            let res: Response
            let data: any

            try {
                const token = getToken()

                res = await fetch(`${API_BASE_URL}/noo/${params.id}/decide`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`
                    },
                    body: JSON.stringify({ action: 'REJECT', reason: reason.trim() })
                })

                data = await res.json().catch(() => ({}))
            } catch {
                setDecideError('Hasil tidak diketahui (koneksi terputus) -- data dimuat ulang, periksa status.')
                await reloadAfterDecide()
                return
            }

            if (!res.ok) {
                if (res.status === 409) {
                    await reloadAfterDecide()
                    return
                }

                setDecideError(data.message || 'Gagal memproses penolakan.')

                if (res.status >= 500) {
                    await reloadAfterDecide()
                }
                return
            }

            await reloadAfterDecide()

        } finally {
            setDeciding(false)
            setActiveAction(null)
        }
    }

    // POST /noo/:id/retry-sync -- hanya SYNC_FAILED/DRY_RUN (backend
    // sendiri yang menolak status lain lewat 409). Sama pola try/catch/
    // finally dengan handleApprove/handleReject: network/parse failure
    // dan status >= 500 keduanya memuat ulang baris supaya UI tidak
    // nyangkut di status lama tanpa pesan.
    const handleRetry = async () => {
        setRetrying(true)
        setRetryError(null)

        try {

            let res: Response
            let data: any

            try {
                const token = getToken()

                res = await fetch(`${API_BASE_URL}/noo/${params.id}/retry-sync`, {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${token}` }
                })

                data = await res.json().catch(() => ({}))
            } catch {
                setRetryError('Hasil tidak diketahui (koneksi terputus) -- data dimuat ulang, periksa status.')
                await reloadAfterDecide()
                return
            }

            if (!res.ok) {
                if (res.status === 409) {
                    await reloadAfterDecide()
                    return
                }

                setRetryError(data.message || 'Gagal menyinkron ulang.')

                if (res.status >= 500) {
                    await reloadAfterDecide()
                }
                return
            }

            setSapSyncResult(data.sapSync)
            await reloadAfterDecide()

        } finally {
            setRetrying(false)
        }
    }

    if (loading) {
        return (
            <div className="max-w-5xl mx-auto p-6">
                <div className="bg-white rounded-3xl shadow-xl p-8">
                    Loading...
                </div>
            </div>
        )
    }

    if (notFound || loadErrorMessage || !noo) {
        return (
            <div className="max-w-5xl mx-auto p-6">
                <div className="bg-white rounded-3xl shadow-xl p-8">
                    <p className="text-slate-500">
                        {notFound
                            ? 'New Outlet Order tidak ditemukan.'
                            : loadErrorMessage || 'Gagal memuat data.'}
                    </p>
                    <button
                        onClick={() => router.push('/noo')}
                        className="mt-4 border border-slate-300 px-4 py-2 rounded-xl"
                    >
                        Kembali
                    </button>
                </div>
            </div>
        )
    }

    const badge = STATUS_BADGE[noo.sap_sync_status] ?? {
        label: noo.sap_sync_status,
        className: 'bg-slate-100 text-slate-500',
    }

    const decidable = noo.sap_sync_status === 'PENDING_APPROVAL'
    const decided = DECIDED_STATUSES.includes(noo.sap_sync_status)
    const photoUrl = resolvePhotoUrl(noo.noo_photo_url)

    // sapSyncResult cuma ada SELAMA sesi ini (hasil transient dari approve/
    // retry barusan). Reopen halaman ini (atau refresh) kehilangan itu --
    // tanpa fallback ini, SYNC_FAILED/DRY_RUN yang dibuka ulang tidak
    // menampilkan kartu hasil sama sekali, padahal alasannya (sap_sync_message,
    // backend) sudah tersedia lewat GET /noo/:id. Mirror pola yang sama
    // dengan mobile NooDetailScreen's `sapSync` derivation.
    const sapSync =
        sapSyncResult ??
        (noo.sap_sync_status === 'SYNC_FAILED' || noo.sap_sync_status === 'DRY_RUN'
            ? { status: noo.sap_sync_status, error: noo.sap_sync_message ?? null, requestId: null }
            : null)

    const canRetry = sapSync?.status === 'SYNC_FAILED' || sapSync?.status === 'DRY_RUN'

    return (
        <div className="max-w-5xl mx-auto p-6">

            <div className="mb-6 flex items-start justify-between">
                <div>
                    <h1 className="text-4xl font-bold text-black">🏬 {noo.name}</h1>
                    <p className="text-slate-500 mt-2">{noo.code}</p>
                </div>
                <span className={`px-3 py-2 rounded-full text-sm font-semibold ${badge.className}`}>
                    {badge.label}
                </span>
            </div>

            {photoUrl && (
                <div className="bg-white rounded-3xl shadow-lg p-6 mb-6">
                    <img
                        src={photoUrl}
                        alt="Foto toko"
                        className="w-full max-h-96 object-contain rounded-2xl"
                    />
                </div>
            )}

            <div className="bg-white rounded-3xl shadow-lg p-6 mb-6">
                <h2 className="text-lg font-bold text-slate-900 mb-4">Identitas</h2>
                <InfoRow label="Area" value={noo.Area?.name} />
                <InfoRow label="Channel" value={noo.Channel?.name} />
                <InfoRow label="Grup" value={noo.CustomerGroup?.name} />
                <InfoRow label="Class" value={noo.Class?.name} />
                <InfoRow label="Alamat" value={noo.address} />
                <InfoRow label="Pemilik" value={noo.owner_name} />
                <InfoRow label="Telepon" value={noo.phone} />
                <InfoRow label="Kelurahan" value={noo.kelurahan} />
                <InfoRow label="Kecamatan" value={noo.kecamatan} />
                <InfoRow label="Kabupaten" value={noo.kabupaten} />
                <InfoRow label="Diajukan Oleh" value={noo.NooSubmittedBy?.name} />
                <InfoRow
                    label="Tanggal Diajukan"
                    value={noo.noo_submitted_at ? new Date(noo.noo_submitted_at).toLocaleString('id-ID') : null}
                />
                {noo.noo_decided_at && (
                    <InfoRow
                        label="Diputuskan Oleh"
                        value={`${noo.NooDecidedBy?.name ?? '-'} pada ${new Date(noo.noo_decided_at).toLocaleString('id-ID')}`}
                    />
                )}
            </div>

            <div className="bg-white rounded-3xl shadow-lg p-6 mb-6">
                <h2 className="text-lg font-bold text-slate-900 mb-4">Klasifikasi & Komersial</h2>
                <InfoRow label="Cabang" value={noo.branch} />
                <InfoRow
                    label="Sub Group"
                    value={noo.sub_group ? SUB_GROUP_LABELS[noo.sub_group] ?? noo.sub_group : null}
                />
                <InfoRow label="Termin Pembayaran" value={noo.PaymentTerms?.name} />
                {decided && (
                    <>
                        <InfoRow label="Credit Limit" value={Number(noo.credit_line).toLocaleString('id-ID')} />
                        <InfoRow label="Commitment Limit" value={Number(noo.debt_line).toLocaleString('id-ID')} />
                    </>
                )}
                {noo.card_code && <InfoRow label="Card Code SAP" value={noo.card_code} />}
            </div>

            <div className="bg-white rounded-3xl shadow-lg p-6 mb-6">
                <h2 className="text-lg font-bold text-slate-900 mb-4">Data Pajak</h2>
                <InfoRow
                    label="Status PKP"
                    value={noo.pkp_status ? PKP_STATUS_LABELS[noo.pkp_status] ?? noo.pkp_status : null}
                />
                <InfoRow label="NIK" value={noo.nik} />
                <InfoRow label="Nomor NPWP" value={noo.npwp_number} />
                <InfoRow label="Nama NPWP" value={noo.npwp_nama} />
                <InfoRow label="Alamat NPWP" value={noo.npwp_alamat} />
            </div>

            {noo.sap_sync_status === 'REJECTED' && noo.noo_rejected_reason && (
                <div className="bg-white rounded-3xl shadow-lg p-6 mb-6">
                    <h2 className="text-lg font-bold text-slate-900 mb-4">Alasan Penolakan</h2>
                    <p className="text-slate-700">{noo.noo_rejected_reason}</p>
                </div>
            )}

            {sapSync && (
                <div
                    className={`rounded-3xl shadow-lg p-6 mb-6 ${
                        sapSync.status === 'SYNCED'
                            ? 'bg-green-50'
                            : sapSync.status === 'DRY_RUN'
                                ? 'bg-amber-50'
                                : 'bg-red-50'
                    }`}
                >
                    <h2 className="text-lg font-bold text-slate-900 mb-2">Hasil Sinkron SAP</h2>
                    <p className="font-semibold">
                        {sapSync.status === 'SYNCED'
                            ? 'Tersinkron ke SAP'
                            : sapSync.status === 'DRY_RUN'
                                ? 'Dry Run — belum tersinkron ke SAP'
                                : STATUS_BADGE[sapSync.status]?.label ?? sapSync.status}
                    </p>
                    {sapSync.error && (
                        <p className="text-red-700 mt-2">{sapSync.error}</p>
                    )}
                    {sapSync.requestId && (
                        <p className="text-slate-400 text-xs mt-2">Request ID: {sapSync.requestId}</p>
                    )}

                    {canRetry && (
                        <button
                            onClick={handleRetry}
                            disabled={retrying}
                            className="mt-4 bg-slate-800 hover:bg-slate-900 disabled:bg-slate-400 text-white px-6 py-3 rounded-2xl font-semibold"
                        >
                            {retrying ? 'Menyinkron ulang...' : '🔄 Coba Sinkron Lagi'}
                        </button>
                    )}

                    {retryError && (
                        <p className="text-red-700 mt-3 text-sm">{retryError}</p>
                    )}
                </div>
            )}

            {decideError && (
                <div className="bg-red-50 text-red-700 rounded-2xl p-4 mb-6 shadow">
                    {decideError}
                </div>
            )}

            {decidable && (
                <div className="bg-white rounded-3xl shadow-lg p-6">
                    <h2 className="text-lg font-bold text-slate-900 mb-4">Keputusan</h2>

                    <div className="grid md:grid-cols-2 gap-5 mb-6">
                        <div>
                            <label className="font-medium">Credit Limit</label>
                            <input
                                type="text"
                                inputMode="numeric"
                                value={creditLine}
                                onChange={(e) => {
                                    setCreditLine(e.target.value)
                                    if (creditLineError) setCreditLineError(null)
                                }}
                                disabled={deciding}
                                placeholder="0"
                                className="w-full border rounded-2xl px-4 py-3 mt-2"
                            />
                            {creditLineError && (
                                <p className="text-red-600 text-sm mt-1">{creditLineError}</p>
                            )}
                        </div>

                        <div>
                            <label className="font-medium">Commitment Limit</label>
                            <input
                                type="text"
                                inputMode="numeric"
                                value={debtLine}
                                onChange={(e) => {
                                    setDebtLine(e.target.value)
                                    if (debtLineError) setDebtLineError(null)
                                }}
                                disabled={deciding}
                                placeholder="0"
                                className="w-full border rounded-2xl px-4 py-3 mt-2"
                            />
                            {debtLineError && (
                                <p className="text-red-600 text-sm mt-1">{debtLineError}</p>
                            )}
                        </div>
                    </div>

                    <div className="flex gap-3">
                        <button
                            onClick={handleApprove}
                            disabled={deciding}
                            className="flex-1 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-400 text-white px-8 py-4 rounded-2xl font-semibold"
                        >
                            {deciding && activeAction === 'approve' ? 'Memproses...' : '✅ Setujui'}
                        </button>

                        <button
                            onClick={() => setShowRejectInput((prev) => !prev)}
                            disabled={deciding}
                            className="flex-1 border border-slate-300 disabled:opacity-40 px-8 py-4 rounded-2xl font-semibold"
                        >
                            ❌ Tolak
                        </button>
                    </div>

                    {showRejectInput && (
                        <div className="mt-6">
                            <label className="font-medium">Alasan Penolakan</label>
                            <textarea
                                value={reason}
                                onChange={(e) => setReason(e.target.value)}
                                disabled={deciding}
                                rows={4}
                                className="w-full border rounded-2xl px-4 py-3 mt-2"
                            />
                            <button
                                onClick={handleReject}
                                disabled={deciding}
                                className="mt-4 bg-red-600 hover:bg-red-700 disabled:bg-slate-400 text-white px-8 py-4 rounded-2xl font-semibold"
                            >
                                {deciding && activeAction === 'reject' ? 'Memproses...' : 'Kirim Penolakan'}
                            </button>
                        </div>
                    )}
                </div>
            )}

        </div>
    )
}
