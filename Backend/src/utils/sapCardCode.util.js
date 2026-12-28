// Kata umum di nama toko yang tidak dipakai sebagai sumber 3 huruf kode.
const COMMON_WORDS = new Set(['TOKO', 'WARUNG', 'UD', 'CV', 'PT'])

/**
 * Bagian CardCode sebelum nomor urut: {3 huruf nama toko}{areaCode}.
 *
 * @param {{storeName: string, areaCode: string}} params
 * @returns {string}
 */
function cardCodePrefix({ storeName, areaCode }) {
  const tokens = String(storeName ?? '').toUpperCase().split(/\s+/)

  let letters = ''
  for (const token of tokens) {
    if (COMMON_WORDS.has(token)) continue
    const onlyLetters = token.replace(/[^A-Z]/g, '')
    if (onlyLetters === '') continue
    letters = onlyLetters
    break
  }

  const three = letters.slice(0, 3).padEnd(3, 'X')

  return `${three}${String(areaCode ?? '').toUpperCase()}`
}

/**
 * Kandidat CardCode SAP untuk customer NOO.
 * Format: {3 huruf nama toko}{areaCode}{urutan 3 digit}, semua huruf besar.
 * attempt 0 -> urutan 001, attempt 1 -> 002, dst. Di atas 999 urutannya
 * melebar jadi 4 digit, tidak dipotong.
 *
 * @param {{storeName: string, areaCode: string, attempt: number}} params
 * @returns {string}
 */
function generateCandidateCardCode({ storeName, areaCode, attempt }) {
  const urutan = String(attempt + 1).padStart(3, '0')

  return `${cardCodePrefix({ storeName, areaCode })}${urutan}`
}

module.exports = { generateCandidateCardCode, cardCodePrefix }
