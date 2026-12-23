class FileGatewayError extends Error {}

function baseUrl() {
  return process.env.FILE_GATEWAY_BASE_URL
}

function apiKey() {
  return process.env.FILE_GATEWAY_API_KEY
}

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
    })
    if (!res.ok) {
      throw new FileGatewayError(`upload gagal: status ${res.status}`)
    }
    json = await res.json()
  } catch (err) {
    if (err instanceof FileGatewayError) throw err
    throw new FileGatewayError(`upload gagal: ${err.message}`)
  }

  return { id: json.id }
}

async function resolveLinks(ids) {
  const hasil = new Map()
  if (ids.length === 0) return hasil

  const gagal = () => {
    console.warn(`resolveLinks gagal untuk ${ids.length} id, semua dibalas null`)
    return new Map(ids.map((id) => [id, null]))
  }

  let urlPerId
  try {
    const res = await fetch(`${baseUrl()}/v1/files/links`, {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    })
    if (!res.ok) return gagal()
    const json = await res.json()
    urlPerId = new Map((json.links || []).map((l) => [l.id, l.url]))
  } catch (err) {
    return gagal()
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
  uploadFile,
  resolveLinks,
  deleteFile,
}
