'use strict'

function adapterRateLimit (res, text) {
  let body
  try { body = JSON.parse(text) } catch {}
  const retry = Number(res.headers.get('retry-after')) || Number(body?.retryAfterSeconds)
  const seconds = Number.isSafeInteger(retry) && retry > 0 ? retry : 300
  return Object.assign(new Error('HedgeDoc request limit reached. Retry in ' + seconds + ' seconds.'), {
    statusCode: 429, retryAfterSeconds: seconds
  })
}

function stage (job, now = Date.now()) {
  if (!job.waitUntil || job.state !== 'running') return job.stage
  const seconds = Math.max(0, Math.ceil((job.waitUntil - now) / 1000))
  return job.stage + ' · HedgeDoc limit reached. Resuming in ' +
    Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

// Wait between independent adapter GETs, outside the 120-second HTTP timeout.
// Never re-run the SSH scan, a Hermes request or a POST after a rate limit.
async function readInventory (job, load, {
  now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
} = {}) {
  for (let attempt = 0; ; attempt++) {
    if (job.cancelled) throw Error('Cancelled')
    try {
      const data = await load()
      if (job.cancelled) throw Error('Cancelled')
      if (!Array.isArray(data?.items) || data.failed) throw Error('Inventory read incomplete')
      return data
    } catch (error) {
      if (job.cancelled || error.statusCode !== 429 || attempt >= 3) throw error
      const seconds = error.retryAfterSeconds
      if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 900) throw error
      job.waitUntil = now() + seconds * 1000 + 350
      try {
        while (!job.cancelled && now() < job.waitUntil) {
          await sleep(Math.min(1000, job.waitUntil - now()))
        }
      } finally {
        delete job.waitUntil
      }
    }
  }
}

// Used only by board GETs. Discovery has its own cancellation and retry loop.
async function readPage (get, sleep = ms => new Promise(resolve => setTimeout(resolve,ms))) {
  let remaining = 32000
  for (let attempt=0; ; attempt++) {
    try { return await get() } catch (error) {
      const seconds = error.retryAfterSeconds
      const ms = seconds * 1000 + 350
      if (error.statusCode !== 429 || !Number.isSafeInteger(seconds) ||
          seconds < 1 || attempt >= 2 || ms > remaining) throw error
      remaining -= ms
      await sleep(ms)
    }
  }
}
module.exports = { adapterRateLimit, readInventory, stage, readPage }
