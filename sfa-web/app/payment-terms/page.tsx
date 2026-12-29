'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { API_BASE_URL } from '@/app/utils/api-config'

interface PaymentTerm {
    id: number
    code?: string
    name?: string
    group_num?: number | string | null
}

export default function PaymentTermsPage() {

    const [paymentTerms, setPaymentTerms] = useState<PaymentTerm[]>([])
    const [search, setSearch] = useState('')
    const [role, setRole] = useState('')

    const [form, setForm] = useState({ code: '', name: '', group_num: '' })
    const [editId, setEditId] = useState<number | null>(null)
    const [saving, setSaving] = useState(false)

    const fetchPaymentTerms = async () => {

        const token = localStorage.getItem('token')

        const res = await fetch(`${API_BASE_URL}/payment-terms`, {
            headers: { Authorization: `Bearer ${token}` }
        })

        const data = await res.json()

        setPaymentTerms(Array.isArray(data) ? data : [])

    }

    useEffect(() => {
        setRole(localStorage.getItem('role') || '')
        fetchPaymentTerms()
    }, [])

    const isAdmin = role === 'ADMINISTRATOR'

    const PAGE_SIZE = 10
    const [page, setPage] = useState(1)

    const filteredPaymentTerms = paymentTerms.filter((p: PaymentTerm) => {
        const keyword = search.toLowerCase()
        return (
            p.name?.toLowerCase().includes(keyword) ||
            p.code?.toLowerCase().includes(keyword)
        )
    })

    const totalPages = Math.max(1, Math.ceil(filteredPaymentTerms.length / PAGE_SIZE))
    const halamanAman = Math.min(page, totalPages)
    const paymentTermsHalamanIni = filteredPaymentTerms.slice(
        (halamanAman - 1) * PAGE_SIZE,
        halamanAman * PAGE_SIZE
    )

    const handleEdit = (p: PaymentTerm) => {
        setEditId(p.id)
        setForm({
            code: p.code || '',
            name: p.name || '',
            group_num: p.group_num != null ? String(p.group_num) : ''
        })
    }

    const handleCancelEdit = () => {
        setEditId(null)
        setForm({ code: '', name: '', group_num: '' })
    }

    const handleDelete = async (p: PaymentTerm) => {

        if (!confirm(`Hapus payment term "${p.name}"? Tindakan ini tidak bisa dibatalkan.`)) {
            return
        }

        const token = localStorage.getItem('token')

        const res = await fetch(`${API_BASE_URL}/payment-terms/${p.id}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` }
        })

        const data = await res.json()

        if (!res.ok) {
            alert(data.message || 'Gagal menghapus payment term')
            return
        }

        fetchPaymentTerms()

    }

    const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {

        e.preventDefault()

        const token = localStorage.getItem('token')

        const url = editId
            ? `${API_BASE_URL}/payment-terms/${editId}`
            : `${API_BASE_URL}/payment-terms`

        const method = editId ? 'PUT' : 'POST'

        setSaving(true)

        const res = await fetch(url, {

            method,

            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`
            },

            body: JSON.stringify(form)

        })

        const data = await res.json()

        setSaving(false)

        if (!res.ok) {
            alert(data.message || 'Gagal menyimpan payment term')
            return
        }

        alert(editId ? 'Payment term berhasil diupdate' : 'Payment term berhasil ditambahkan')

        setForm({ code: '', name: '', group_num: '' })
        setEditId(null)

        fetchPaymentTerms()

    }

    return (
        <div className="p-6 space-y-6 bg-slate-50 min-h-screen">

            {/* HEADER */}
            <div className="bg-white rounded-3xl p-6 shadow-lg">
                <h1 className="text-3xl font-bold text-slate-900">
                    💳 Payment Terms Management
                </h1>
                <p className="text-slate-500 mt-1">
                    Termin pembayaran customer -- Group Num disimpan sebagai
                    data admin; belum dikirim ke SAP.
                </p>
            </div>

            {/* FORM */}
            {isAdmin && (
                <div className="bg-white rounded-3xl p-6 shadow-lg space-y-4">

                    <h2 className="font-bold text-slate-900">
                        {editId ? '✏️ Edit Payment Term' : '➕ Tambah Payment Term Baru'}
                    </h2>

                    <form onSubmit={handleSubmit} className="grid md:grid-cols-4 gap-4 items-end">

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
                            <label className="text-sm text-slate-500">Group Num (SAP)</label>
                            <input
                                type="number"
                                step="1"
                                value={form.group_num}
                                onChange={(e) => setForm({ ...form, group_num: e.target.value })}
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
                                {saving ? 'Menyimpan...' : editId ? 'Update' : 'Tambah Payment Term'}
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
                    placeholder="🔍 Search payment term..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="flex-1 border rounded-2xl p-3"
                />

            </div>

            {/* LIST */}
            <div className="bg-white rounded-3xl shadow-lg overflow-hidden">

                <table className="w-full text-left">

                    <thead className="bg-slate-50 border-b border-slate-200">

                        <tr>

                            <th className="p-4 text-sm font-semibold text-slate-500">Code</th>
                            <th className="p-4 text-sm font-semibold text-slate-500">Name</th>
                            <th className="p-4 text-sm font-semibold text-slate-500">Group Num</th>
                            {isAdmin && (
                                <th className="p-4 text-sm font-semibold text-slate-500">Aksi</th>
                            )}

                        </tr>

                    </thead>

                    <tbody>

                        {paymentTermsHalamanIni.map((p: PaymentTerm) => (

                            <tr
                                key={p.id}
                                className="border-b border-slate-100 hover:bg-slate-50"
                            >

                                <td className="p-4 text-slate-600">{p.code}</td>

                                <td className="p-4 font-semibold text-slate-900">{p.name}</td>

                                <td className="p-4 text-slate-600">{p.group_num ?? '-'}</td>

                                {isAdmin && (
                                    <td className="p-4 flex gap-2">
                                        <button
                                            onClick={() => handleEdit(p)}
                                            className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-sm font-semibold"
                                        >
                                            Edit
                                        </button>
                                        <button
                                            onClick={() => handleDelete(p)}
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
                            Halaman {halamanAman} dari {totalPages} ({filteredPaymentTerms.length} payment term)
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
