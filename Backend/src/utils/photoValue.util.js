/**
 * Klasifikasi nilai foto yang tersimpan di field_values.
 *
 * - 'empty'        : null / undefined / string kosong
 * - 'external'     : URL http(s) eksternal
 * - 'legacy_local' : path upload lokal lama (/uploads/...)
 * - 'gateway_id'   : id file dari file gateway (sisanya)
 */
function classifyPhotoValue(value) {
    if (value === null || value === undefined || value === '') return 'empty'
    if (value.startsWith('http://') || value.startsWith('https://')) return 'external'
    if (value.startsWith('/uploads/')) return 'legacy_local'
    return 'gateway_id'
}

/**
 * Kumpulkan gateway id unik (urutan insersi pertama) dari daftar nilai foto.
 */
function collectGatewayIds(values) {
    const ids = new Set()
    for (const value of values) {
        if (classifyPhotoValue(value) === 'gateway_id') ids.add(value)
    }
    return [...ids]
}

/**
 * Ganti gateway id dengan url hasil resolve dari linkMap.
 * Gateway id yang tidak ada di map (missing) menjadi null.
 * Nilai selain gateway id dikembalikan apa adanya tanpa menyentuh linkMap.
 */
function applyResolvedLink(value, linkMap) {
    if (classifyPhotoValue(value) !== 'gateway_id') return value
    return linkMap.get(value) ?? null
}

module.exports = { classifyPhotoValue, collectGatewayIds, applyResolvedLink }
