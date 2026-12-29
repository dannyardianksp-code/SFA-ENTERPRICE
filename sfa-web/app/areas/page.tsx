'use client'

import { useEffect, useState } from 'react'
import { API_BASE_URL } from '@/app/utils/api-config'

const DEFAULT_RADIUS = 50

const TIMEZONE_OPTIONS = [
    { value: 'Asia/Jakarta', label: 'WIB -- Asia/Jakarta' },
    { value: 'Asia/Makassar', label: 'WITA -- Asia/Makassar' },
    { value: 'Asia/Jayapura', label: 'WIT -- Asia/Jayapura' },
]

const TIMEZONE_LABEL: Record<string, string> = {
    'Asia/Jakarta': 'WIB',
    'Asia/Makassar': 'WITA',
    'Asia/Jayapura': 'WIT',
}

export default function AreasPage() {

    const [areas, setAreas] = useState<any[]>([])
    const [channels, setChannels] = useState<any[]>([])
    const [search, setSearch] = useState('')
    const [role, setRole] = useState('')
    const [channelFilter, setChannelFilter] = useState('ALL')

    const [form, setForm] = useState({ code: '', name: '', checkin_radius_meters: '', timezone: 'Asia/Jakarta', channel_id: '', rayon: '', wilayah: '' })
    const [editId, setEditId] = useState<number | null>(null)
    const [saving, setSaving] = useState(false)

    const fetchAreas = async () => {

        const token = localStorage.getItem('token')

        const [areaRes, channelRes] = await Promise.all([
            fetch(`${API_BASE_URL}/areas`, {
                headers: { Authorization: `Bearer ${token}` }
            }),
            fetch(`${API_BASE_URL}/channels`, {
                headers: { Authorization: `Bearer ${token}` }
            })
        ])

        const data = await areaRes.json()
        const channelData = await channelRes.json()

        setAreas(Array.isArray(data) ? data : [])
        setChannels(Array.isArray(channelData) ? channelData : [])

    }

    useEffect(() => {
        setRole(localStorage.getItem('role') || '')
        fetchAreas()
    }, [])

    const isAdmin = role === 'ADMINISTRATOR'

    const PAGE_SIZE = 10
    const [page, setPage] = useState(1)

    const channelName = (channelId: number | null) => {
        if (!channelId) return 'Semua Channel'
        return channels.find((ch: any) => ch.id === channelId)?.name || '-'
    }

    const filteredAreas = areas.filter((a: any) => {
        const keyword = search.toLowerCase()
        const matchSearch =
            a.name?.toLowerCase().includes(keyword) ||
            a.code?.toLowerCase().includes(keyword)

        const matchChannel =
            channelFilter === 'ALL' || String(a.channel_id || '') === channelFilter

        return matchSearch && matchChannel
    })

    const totalPages = Math.max(1, Math.ceil(filteredAreas.length / PAGE_SIZE))
    const halamanAman = Math.min(page, totalPages)
    const areasHalamanIni = filteredAreas.slice(
        (halamanAman - 1) * PAGE_SIZE,
        halamanAman * PAGE_SIZE
    )

    const handleEdit = (a: any) => {
        setEditId(a.id)
        setForm({
            code: a.code || '',
            name: a.name || '',
            checkin_radius_meters:
                a.checkin_radius_meters != null ? String(a.checkin_radius_meters) : '',
            timezone: a.timezone || 'Asia/Jakarta',
            channel_id: a.channel_id ? String(a.channel_id) : '',
            rayon: a.rayon || '',
            wilayah: a.wilayah || ''
        })
    }

    const handleCancelEdit = () => {
        setEditId(null)
        setForm({ code: '', name: '', checkin_radius_meters: '', timezone: 'Asia/Jakarta', channel_id: '', rayon: '', wilayah: '' })
    }

    const handleDelete = async (a: any) => {

        if (!confirm(`Hapus area "${a.name}"? Tindakan ini tidak bisa dibatalkan.`)) {
            return
        }

        const token = localStorage.getItem('token')

        const res = await fetch(`${API_BASE_URL}/areas/${a.id}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` }
        })

        const data = await res.json()

        if (!res.ok) {
            alert(data.message || 'Gagal menghapus area')
            return
        }

        fetchAreas()

    }

    const handleSubmit = async (e: any) => {

        e.preventDefault()

        const token = localStorage.getItem('token')

        const url = editId
            ? `${API_BASE_URL}/areas/${editId}`
            : `${API_BASE_URL}/areas`

        const method = editId ? 'PUT' : 'POST'

        setSaving(true)

        const res = await fetch(url, {

            method,

            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`
            },

            body: JSON.stringify({
                code: form.code,
                name: form.name,
                checkin_radius_meters: form.checkin_radius_meters || null,
                timezone: form.timezone,
                channel_id: form.channel_id || null,
                rayon: form.rayon,
                wilayah: form.wilayah
            })

        })

        const data = await res.json()

        setSaving(false)

        if (!res.ok) {
            alert(data.message || 'Gagal menyimpan area')
            return
        }

        alert(editId ? 'Area berhasil diupdate' : 'Area berhasil ditambahkan')

        setForm({ code: '', name: '', checkin_radius_meters: '', timezone: 'Asia/Jakarta', channel_id: '', rayon: '', wilayah: '' })
        setEditId(null)

        fetchAreas()

    }

    return (
        <div className="p-6 space-y-6 bg-slate-50 min-h-screen">

            {/* HEADER */}
            <div className="bg-white rounded-3xl p-6 shadow-lg">
                <h1 className="text-3xl font-bold text-slate-900">
                    📍 Area Management
                </h1>
                <p className="text-slate-500 mt-1">
                    Radius check-in kunjungan per area -- kosong berarti pakai default {DEFAULT_RADIUS} meter.
                </p>
            </div>

            {/* FORM */}
            {isAdmin && (
                <div className="bg-white rounded-3xl p-6 shadow-lg space-y-4">

                    <h2 className="font-bold text-slate-900">
                        {editId ? '✏️ Edit Area' : '➕ Tambah Area Baru'}
                    </h2>

                    <form onSubmit={handleSubmit} className="grid md:grid-cols-8 gap-4 items-end">

                        <div>
                            <label className="text-sm text-slate-500">Code</label>
                            <input
                                value={form.code}
                                onChange={(e) => setForm({ ...form, code: e.target.value })}
                                className="w-full mt-2 border rounded-xl p-3"
                                required
                            />
                        </div>

                        <div>
                            <label className="text-sm text-slate-500">Name</label>
                            <input
                                value={form.name}
                                onChange={(e) => setForm({ ...form, name: e.target.value })}
                                className="w-full mt-2 border rounded-xl p-3"
                                required
                            />
                        </div>

                        <div>
                            <label className="text-sm text-slate-500">
                                Radius (meter, opsional)
                            </label>
                            <input
                                type="number"
                                min={1}
                                placeholder={String(DEFAULT_RADIUS)}
                                value={form.checkin_radius_meters}
                                onChange={(e) =>
                                    setForm({ ...form, checkin_radius_meters: e.target.value })
                                }
                                className="w-full mt-2 border rounded-xl p-3"
                            />
                        </div>

                        <div>
                            <label className="text-sm text-slate-500">
                                Zona Waktu
                            </label>
                            <select
                                value={form.timezone}
                                onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                                className="w-full mt-2 border rounded-xl p-3"
                            >
                                {TIMEZONE_OPTIONS.map((tz) => (
                                    <option key={tz.value} value={tz.value}>{tz.label}</option>
                                ))}
                            </select>
                        </div>

                        <div>
                            <label className="text-sm text-slate-500">
                                Channel (kosongkan = semua channel)
                            </label>
                            <select
                                value={form.channel_id}
                                onChange={(e) => setForm({ ...form, channel_id: e.target.value })}
                                className="w-full mt-2 border rounded-xl p-3"
                            >
                                <option value="">Semua Channel</option>
                                {channels.map((ch: any) => (
                                    <option key={ch.id} value={ch.id}>{ch.name}</option>
                                ))}
                            </select>
                        </div>

                        <div>
                            <label className="text-sm text-slate-500">Rayon</label>
                            <input
                                value={form.rayon}
                                onChange={(e) => setForm({ ...form, rayon: e.target.value })}
                                disabled={!editId}
                                className="w-full mt-2 border rounded-xl p-3 disabled:bg-slate-100 disabled:text-slate-400"
                            />
                            {!editId && (
                                <p className="text-xs text-slate-400 mt-1">
                                    Isi lewat Edit setelah data berhasil dibuat
                                </p>
                            )}
                        </div>

                        <div>
                            <label className="text-sm text-slate-500">Wilayah</label>
                            <input
                                value={form.wilayah}
                                onChange={(e) => setForm({ ...form, wilayah: e.target.value })}
                                disabled={!editId}
                                className="w-full mt-2 border rounded-xl p-3 disabled:bg-slate-100 disabled:text-slate-400"
                            />
                            {!editId && (
                                <p className="text-xs text-slate-400 mt-1">
                                    Isi lewat Edit setelah data berhasil dibuat
                                </p>
                            )}
                        </div>

                        <div className="flex gap-3">

                            <button
                                type="submit"
                                disabled={saving}
                                className="flex-1 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-400 text-white py-3 rounded-xl font-semibold"
                            >
                                {saving ? 'Menyimpan...' : editId ? 'Update' : 'Tambah Area'}
                            </button>

                            {editId && (
                                <button
                                    type="button"
                                    onClick={handleCancelEdit}
                                    className="border border-slate-300 px-4 py-3 rounded-xl font-semibold hover:bg-slate-100"
                                >
                                    Batal
                                </button>
                            )}

                        </div>

                    </form>

                </div>
            )}

            <div className="bg-white rounded-3xl p-4 shadow flex gap-3 items-center">

                <input
                    type="text"
                    placeholder="🔍 Search area..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="flex-1 border rounded-2xl p-3"
                />

                <select
                    value={channelFilter}
                    onChange={(e) => { setChannelFilter(e.target.value); setPage(1) }}
                    className="border rounded-2xl p-3"
                >
                    <option value="ALL">🏷️ Semua Channel</option>
                    {channels.map((ch: any) => (
                        <option key={ch.id} value={ch.id}>{ch.name}</option>
                    ))}
                </select>

            </div>

            {/* LIST */}
            <div className="bg-white rounded-3xl shadow-lg overflow-hidden">

                <table className="w-full text-left">

                    <thead className="bg-slate-50 border-b border-slate-200">

                        <tr>

                            <th className="p-4 text-sm font-semibold text-slate-500">Code</th>
                            <th className="p-4 text-sm font-semibold text-slate-500">Name</th>
                            <th className="p-4 text-sm font-semibold text-slate-500">Radius Check-in (meter)</th>
                            <th className="p-4 text-sm font-semibold text-slate-500">Zona Waktu</th>
                            <th className="p-4 text-sm font-semibold text-slate-500">Channel</th>
                            <th className="p-4 text-sm font-semibold text-slate-500">Rayon</th>
                            <th className="p-4 text-sm font-semibold text-slate-500">Wilayah</th>
                            {isAdmin && (
                                <th className="p-4 text-sm font-semibold text-slate-500">Aksi</th>
                            )}

                        </tr>

                    </thead>

                    <tbody>

                        {areasHalamanIni
                            .map((a: any) => (

                                <tr
                                    key={a.id}
                                    className="border-b border-slate-100 hover:bg-slate-50"
                                >

                                    <td className="p-4 text-slate-600">{a.code}</td>

                                    <td className="p-4 font-semibold text-slate-900">{a.name}</td>

                                    <td className="p-4 text-slate-600">
                                        {a.checkin_radius_meters ?? `${DEFAULT_RADIUS} (default)`}
                                    </td>

                                    <td className="p-4 text-slate-600">
                                        {TIMEZONE_LABEL[a.timezone] || a.timezone || 'WIB'}
                                    </td>

                                    <td className="p-4">
                                        <span
                                            className={`px-3 py-1 rounded-full text-xs font-semibold ${a.channel_id
                                                ? 'bg-blue-50 text-blue-700'
                                                : 'bg-slate-100 text-slate-500'
                                                }`}
                                        >
                                            {channelName(a.channel_id)}
                                        </span>
                                    </td>

                                    <td className="p-4 text-slate-600">{a.rayon || '-'}</td>

                                    <td className="p-4 text-slate-600">{a.wilayah || '-'}</td>

                                    {isAdmin && (
                                        <td className="p-4 flex gap-2">
                                            <button
                                                onClick={() => handleEdit(a)}
                                                className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-sm font-semibold"
                                            >
                                                Edit
                                            </button>
                                            <button
                                                onClick={() => handleDelete(a)}
                                                className="bg-red-600 hover:bg-red-700 text-white px-4 py-2 rounded-xl text-sm font-semibold"
                                            >
                                                🗑 Delete
                                            </button>
                                        </td>
                                    )}

                                </tr>

                            ))}

                    </tbody>

                </table>

                {totalPages > 1 && (
                    <div className="flex items-center justify-between p-4 border-t border-slate-200">

                        <span className="text-sm text-slate-500">
                            Halaman {halamanAman} dari {totalPages} ({filteredAreas.length} area)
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
