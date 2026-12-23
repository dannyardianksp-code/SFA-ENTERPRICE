class FileGatewayError extends Error {}

function baseUrl() {
  return process.env.FILE_GATEWAY_BASE_URL
}

function apiKey() {
  return process.env.FILE_GATEWAY_API_KEY
}

// Batas waktu tiap panggilan ke gateway. Tanpa ini, gateway yang nerima
// koneksi tapi macet bikin request kita nunggu default undici (~300 detik).
// Upload dibuat 8 detik supaya fallback disk masih jauh di dalam timeout
// client mobile (15 detik).
const TIMEOUT_UPLOAD_MS = 8000
const TIMEOUT_LINKS_MS = 5000
const TIMEOUT_DELETE_MS = 5000

async function uploadFile(buffer, originalName, mimeType, category) {
  const form = new FormData()
  form.append('category', category)
  form.append('file', new Blob([buffer], { type: mimeType }), originalName)

  let json
  try {
    const res = await fetch(`${baseUrl()}/v1/files`, {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey() },
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_UPLOAD_MS),
    })
    if (!res.ok) {
      throw new FileGatewayError(`upload gagal: status ${res.status}`)
    }
    json = await res.json()
    // 2xx tanpa id yang valid (body null, {}, error dari proxy, dst) harus
    // diperlakukan sebagai gagal supaya storePhoto fallback ke disk --
    // jangan sampai foto tersimpan null tapi response bilang sukses.
    if (!json || typeof json.id !== 'string' || json.id === '') {
      throw new FileGatewayError('upload gagal: respons tanpa id')
    }
  } catch (err) {
    if (err instanceof FileGatewayError) throw err
    throw new FileGatewayError(`upload gagal: ${err.message}`)
  }

  return { id: json.id }
}

// POST /v1/files/links menolak lebih dari 100 id per panggilan.
const MAKS_ID_PER_LINKS = 100
// Berapa batch yang boleh jalan bersamaan -- laporan bulanan bisa
// ribuan id, jangan sampai satu request kita nembak puluhan request
// paralel sekaligus ke gateway.
const MAKS_BATCH_PARALEL = 4

// Resolve SATU batch (<= MAKS_ID_PER_LINKS id). Tidak pernah throw --
// gagal apa pun (network, non-2xx, body rusak) = semua id DI BATCH INI
// saja yang null, batch lain tidak ikut terdampak.
async function resolveSatuBatch(ids) {
  try {
    const res = await fetch(`${baseUrl()}/v1/files/links`, {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
      signal: AbortSignal.timeout(TIMEOUT_LINKS_MS),
    })
    if (!res.ok) throw new Error(`status ${res.status}`)
    const json = await res.json()
    return new Map((json.links || []).map((l) => [l.id, l.url]))
  } catch (err) {
    console.warn(`resolveLinks gagal untuk ${ids.length} id, semua dibalas null: ${err.message}`)
    return new Map()
  }
}

async function resolveLinks(ids) {
  const hasil = new Map()
  if (ids.length === 0) return hasil

  const batches = []
  for (let i = 0; i < ids.length; i += MAKS_ID_PER_LINKS) {
    batches.push(ids.slice(i, i + MAKS_ID_PER_LINKS))
  }

  const urlPerId = new Map()
  for (let i = 0; i < batches.length; i += MAKS_BATCH_PARALEL) {
    const hasilGrup = await Promise.all(batches.slice(i, i + MAKS_BATCH_PARALEL).map(resolveSatuBatch))
    for (const peta of hasilGrup) {
      for (const [id, url] of peta) urlPerId.set(id, url)
    }
  }

  for (const id of ids) {
    hasil.set(id, urlPerId.get(id) ?? null)
  }
  return hasil
}

async function deleteFile(id) {
  let res
  try {
    res = await fetch(`${baseUrl()}/v1/files/${id}`, {
      method: 'DELETE',
      headers: { 'X-Api-Key': apiKey() },
      signal: AbortSignal.timeout(TIMEOUT_DELETE_MS),
    })
  } catch (err) {
    console.warn(`deleteFile gagal untuk ${id}: ${err.message}`)
    return
  }

  if (!res.ok) {
    console.warn(`deleteFile gagal untuk ${id}: status ${res.status}`)
  }
}

module.exports = {
  FileGatewayError,
  TIMEOUT_UPLOAD_MS,
  TIMEOUT_LINKS_MS,
  TIMEOUT_DELETE_MS,
  uploadFile,
  resolveLinks,
  deleteFile,
}
