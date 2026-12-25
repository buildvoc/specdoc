'use strict'

// A single adapter instance uses a single HD2_URL and HD2_TOKEN.
// No shared credentials, raw notes or error bodies are stored here.
function secondsUntilRetry (headers, text, now = Date.now()) {
  const retry = headers.get('retry-after')?.trim()
  if (retry && /^\d+$/.test(retry)) return Math.max(1, Number(retry))
  if (retry && Number.isFinite(Date.parse(retry))) {
    return Math.max(1, Math.ceil((Date.parse(retry) - now) / 1000))
  }
  // Fastify's draft and older reset headers both count down in seconds.
  const reset = headers.get('ratelimit-reset') || headers.get('x-ratelimit-reset')
  if (reset && /^\d+$/.test(reset)) return Math.max(1, Number(reset))
  let body
  try { body = JSON.parse(text) } catch {}
  if (Number.isFinite(body?.expiresIn) && body.expiresIn > 0) {
    return Math.ceil(body.expiresIn / 1000) // Fastify context.ttl is ms
  }
  const m = /\((\d+)\s+(second|minute)s?\)/i.exec(body?.message || '')
  // The English duration is rounded. Allow for the rounding.
  if (m) return /^minute/i.test(m[2]) ? Number(m[1]) * 60 + 31 : Number(m[1]) + 1
  return 300
}

function rateLimit (seconds) {
  seconds = Math.max(1, Math.ceil(seconds))
  return Object.assign(new Error('HedgeDoc request limit reached. Retry in ' + seconds + ' seconds.'), {
    statusCode: 429, retryAfterSeconds: seconds
  })
}

function sendRateLimit (res, sendJson, error) {
  const seconds = error.retryAfterSeconds
  return sendJson(res, 429, {
    error: error.message, service: 'hedgedoc', retryAfterSeconds: seconds
  }, { 'retry-after': String(seconds), 'cache-control': 'no-store' })
}

function createTraffic ({ now = Date.now } = {}) {
  let active = 0
  let blockedUntil = 0
  let budget
  const queue = []
  function pump () {
    while (active < 2 && queue.length) {
      const { start, resolve, reject, required } = queue.shift()
      const time = now()
      if (blockedUntil > time) {
        reject(rateLimit((blockedUntil - time) / 1000))
        continue
      }
      // Avoid opening a private build draft at the end of a known window.
      if (required > 1 && budget && budget.reset > time && budget.left < required + active) {
        reject(rateLimit((budget.reset - time) / 1000))
        continue
      }
      active++
      perform(start).then(resolve, reject).finally(() => { active--; pump() })
    }
  }
  async function perform (start) {
    // The per-request timeout starts when the network call starts.
    const response = await start()
    const headers = response.headers
    const remaining = headers.get('ratelimit-remaining') ?? headers.get('x-ratelimit-remaining')
    const reset = headers.get('ratelimit-reset') ?? headers.get('x-ratelimit-reset')
    if (remaining !== null && /^\d+$/.test(remaining) && reset && /^\d+$/.test(reset)) {
      const time = now()
      const left = Number(remaining)
      if (!budget || budget.reset <= time || left <= budget.left) {
        budget = { left, reset: time + Number(reset) * 1000 }
      }
      if (!left && response.ok) blockedUntil = Math.max(blockedUntil, time + Number(reset) * 1000)
    }
    const text = await response.text()
    if (response.status === 429) {
      const time = now()
      blockedUntil = Math.max(blockedUntil, time + 1000 * secondsUntilRetry(headers, text, time))
      throw rateLimit((blockedUntil - time) / 1000)
    }
    return { response, text }
  }
  // No automatic network retries. Only the board's asynchronous discovery
  // job retries a failed inventory GET, never a write or a Hermes action.
  function request (start, required = 1) {
    return new Promise((resolve, reject) => {
      queue.push({ start, required, resolve, reject })
      pump()
    })
  }
  return { request }
}

// Cache only parsed inventory rows in memory for read-only pages. Each
// traversal rechecks ownership, tags, metadata and all build allocations.
// Write validation and realtime read-back always use the original context.
function createInventoryViews ({ now = Date.now } = {}) {
  const rows = new Map()
  const pendingRows = new Map()
  const loading = new Map()
  let version = 0
  function invalidate () {
    version++
    rows.clear()
    loading.clear()
  }
  async function readItem (metadata, id, read) {
    const stamp = metadata.updatedAt
    if (!stamp) return read()
    const key = JSON.stringify(metadata)
    const time = now()
    const entry = rows.get(id)
    if (entry && entry.key === key && entry.expires > time) return entry.item
    const generation = version
    // Only share reads for identical metadata within the same generation.
    const token = JSON.stringify([generation,id,key])
    if (pendingRows.has(token)) return pendingRows.get(token)
    const result = Promise.resolve().then(read)
    pendingRows.set(token,result)
    let item
    try { item = await result } finally { pendingRows.delete(token) }
    if (item && version === generation && key.length <= 16384) {
      rows.delete(id)
      if (rows.size >= 1024) rows.delete(rows.keys().next().value)
      rows.set(id, { key, item, expires: now() + 90000, since: now() })
    }
    return item
  }
  function view (name, read) {
    if (loading.has(name)) return loading.get(name)
    const generation = version
    const promise = Promise.resolve().then(() => read(readItem)).catch(error => {
      if (error.statusCode === 429 && version === generation) {
        // Keep completed rows across one or more window boundaries.
        // A retry still has to see identical, currently owned metadata.
        const time = now()
        for (const row of rows.values()) {
          if (row.expires > time) {
            row.expires = Math.max(row.expires, Math.min(row.since + 1200000, time + error.retryAfterSeconds * 1000 + 60000))
          }
        }
      }
      throw error
    }).finally(() => {
      if (loading.get(name) === promise) loading.delete(name)
    })
    loading.set(name, promise)
    return promise
  }
  // Allocation counts are read live. A build edit changes no inventory rows.
  function buildChanged () { version++; loading.clear() }
  return { view, invalidate, buildChanged, readItem }
}

module.exports = { createTraffic, createInventoryViews, sendRateLimit, secondsUntilRetry, rateLimit }
