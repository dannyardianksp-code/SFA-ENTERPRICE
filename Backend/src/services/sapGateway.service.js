class SapGatewayError extends Error {}

function baseUrl() {
  return process.env.SAP_GATEWAY_BASE_URL
}

function apiKey() {
  return process.env.SAP_GATEWAY_API_KEY
}

const TIMEOUT_MS = 15000

async function createBusinessPartner(payload, { idempotencyKey, clientUser, clientRef } = {}) {
  const headers = {
    'X-Api-Key': apiKey(),
    'Idempotency-Key': idempotencyKey,
    'Content-Type': 'application/json',
  }
  if (clientUser) headers['X-Client-User'] = clientUser
  if (clientRef) headers['X-Client-Ref'] = clientRef

  let res
  try {
    res = await fetch(`${baseUrl()}/v1/sap/business-partners`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (err) {
    throw new SapGatewayError(`sapGateway gagal: ${err.message}`)
  }

  const requestId = res.headers.get('X-Request-Id') || null
  let body
  try {
    body = await res.json()
  } catch (err) {
    throw new SapGatewayError(`sapGateway gagal: respons bukan JSON (status ${res.status})`)
  }

  if (!res.ok) {
    const errBody = body && typeof body === 'object' ? body : {}
    return {
      ok: false,
      dryRun: false,
      status: res.status,
      data: null,
      error: { code: errBody.code, message: errBody.message, sap: errBody.sap },
      requestId: errBody.requestId || null,
    }
  }

  if (body && body.dryRun === true) {
    return {
      ok: true,
      dryRun: true,
      status: res.status,
      data: body.payload || body,
      error: null,
      requestId,
    }
  }

  return {
    ok: true,
    dryRun: false,
    status: res.status,
    data: body,
    error: null,
    requestId,
  }
}

/**
 * GET /sap/business-partners/{cardCode} -- detail BP, dipakai noo.controller.js
 * untuk memeriksa apakah sebuah CardCode yang SAP bilang "sudah ada" (422
 * collision) itu sebenarnya BusinessPartner milik NOO ini sendiri dari
 * attempt sebelumnya (mis. client timeout padahal SAP sudah sukses) --
 * supaya retry tidak membuat BusinessPartner dobel (Anti-Goal spec).
 *
 * Tidak kirim Idempotency-Key -- GET murni baca, tidak menulis apa pun.
 */
async function getBusinessPartner(cardCode) {
  const headers = {
    'X-Api-Key': apiKey(),
  }

  let res
  try {
    res = await fetch(`${baseUrl()}/v1/sap/business-partners/${encodeURIComponent(cardCode)}`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (err) {
    throw new SapGatewayError(`sapGateway gagal: ${err.message}`)
  }

  const requestId = res.headers.get('X-Request-Id') || null
  let body
  try {
    body = await res.json()
  } catch (err) {
    throw new SapGatewayError(`sapGateway gagal: respons bukan JSON (status ${res.status})`)
  }

  if (!res.ok) {
    const errBody = body && typeof body === 'object' ? body : {}
    return {
      ok: false,
      status: res.status,
      data: null,
      error: { code: errBody.code, message: errBody.message, sap: errBody.sap },
      requestId: errBody.requestId || null,
    }
  }

  return {
    ok: true,
    status: res.status,
    data: body,
    error: null,
    requestId,
  }
}

module.exports = {
  SapGatewayError,
  TIMEOUT_MS,
  createBusinessPartner,
  getBusinessPartner,
}
