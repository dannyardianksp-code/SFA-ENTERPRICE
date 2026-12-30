/**
 * Bagian CardCode sebelum nomor urut: {channelCode}{areaCode}.
 *
 * @param {{channelCode: string, areaCode: string}} params
 * @returns {string}
 */
function cardCodePrefix({ channelCode, areaCode }) {
  return `${String(channelCode ?? '').toUpperCase()}${String(areaCode ?? '').toUpperCase()}`
}

/**
 * Kandidat CardCode SAP untuk customer NOO.
 * Format: {channelCode}{areaCode}{urutan 3 digit}, semua huruf besar.
 * attempt 0 -> urutan 001, attempt 1 -> 002, dst. Di atas 999 urutannya
 * melebar jadi 4 digit, tidak dipotong.
 *
 * @param {{channelCode: string, areaCode: string, attempt: number}} params
 * @returns {string}
 */
function generateCandidateCardCode({ channelCode, areaCode, attempt }) {
  const urutan = String(attempt + 1).padStart(3, '0')

  return `${cardCodePrefix({ channelCode, areaCode })}${urutan}`
}

module.exports = { generateCandidateCardCode, cardCodePrefix }
