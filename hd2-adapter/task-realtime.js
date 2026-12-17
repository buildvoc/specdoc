'use strict'
const { createRequire } = require('node:module')
const path = require('node:path')
const root = '/data/projects/hedgedoc'
function fail (statusCode, message) { return Object.assign(new Error(message), { statusCode }) }
function sessionCookie (header) {
  const found = String(header || '').split(';').map(x => x.trim()).filter(x => /^hedgedoc-session=[^;\s]+$/.test(x))
  return found.length === 1 && found[0].length <= 4096 ? found[0] : ''
}
function loadDependencies () {
  const backend = createRequire(path.join(root, 'backend/package.json'))
  const commons = createRequire(path.join(root, 'commons/package.json'))
  return { WebSocket: backend('ws'), Y: commons('yjs') }
}
function realtimeUrl (base, noteId) {
  const url = new URL(base)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw fail(500, 'Invalid HedgeDoc service URL')
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.pathname = url.pathname.replace(/\/$/, '') + '/realtime'
  url.search = ''; url.hash = ''; url.searchParams.set('noteAlias', noteId)
  return url
}
// Return a single minimal replacement within a known line, without splitting Unicode code points.
function difference (old, next, offset) {
  if (old === next) return null
  const a = Array.from(old), b = Array.from(next)
  let start = 0, end = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  while (end < a.length - start && end < b.length - start && a[a.length - end - 1] === b[b.length - end - 1]) end++
  return { index: offset + a.slice(0, start).join('').length, remove: a.slice(start, a.length - end).join('').length, insert: b.slice(start, b.length - end).join('') }
}
function ordered (edits) { return edits.map((e, i) => ({ e, i })).sort((a, b) => b.e.index - a.e.index || b.e.remove - a.e.remove || b.i - a.i).map(x => x.e) }
function simulate (before, edits) {
  let text = before
  for (const e of ordered(edits)) text = text.slice(0, e.index) + e.insert + text.slice(e.index + e.remove)
  return text
}
// Uses HedgeDoc 2's JSON-framed Yjs protocol, not the incompatible y-websocket wire format.
// No REST writes, no credential persistence, and no automatic retry after an uncertain write.
async function writeRealtime ({ base, noteId, cookie, before, after, edits, verify, deps, timeoutMs = 12000 }) {
  if (before === after) return
  cookie = sessionCookie(cookie)
  if (!cookie) throw fail(401, 'Sign in to HedgeDoc on the same hostname as SpecDoc, then ask again. Live writes require the existing HedgeDoc browser session.')
  if (!Array.isArray(edits) || !edits.length || edits.some(e => !Number.isInteger(e.index) || !Number.isInteger(e.remove) || e.index < 0 || e.remove < 0 || e.index + e.remove > before.length || typeof e.insert !== 'string') || simulate(before, edits) !== after) throw fail(500, 'Task edit ranges did not match the confirmed proposal')
  let WebSocket, Y
  try { ({ WebSocket, Y } = deps || loadDependencies()) } catch { throw fail(503, 'HedgeDoc realtime dependencies are unavailable; no changes written') }
  const url = realtimeUrl(base, noteId)
  return new Promise((resolve, reject) => {
    const doc = new Y.Doc()
    let ws, readyTimer, timer, finished = false, sent = false, requested = false, answered = false, peerReady = false
    const finish = error => {
      if (finished) return
      finished = true; clearTimeout(timer); clearInterval(readyTimer)
      if (ws) { try { if (ws.readyState === 1) ws.close(); else if (ws.readyState === 0) ws.terminate() } catch {} }
      doc.destroy()
      if (error) reject(error); else resolve()
    }
    const uncertain = () => fail(502, 'Realtime update sent but not verified. Reload the note before retrying; do not submit the same change again.')
    const send = (type, payload) => ws.send(JSON.stringify(payload === undefined ? { type } : { type, payload }))
    const state = () => {
      if (!requested && answered && peerReady) {
        requested = true; clearInterval(readyTimer)
        send('NOTE_CONTENT_STATE_REQUEST', Array.from(Y.encodeStateVector(doc)))
      }
    }
    const check = async () => {
      // The API GET reads current live content in HedgeDoc; keep our socket open until verified.
      for (let i = 0; i < 12 && !finished; i++) {
        try { if (await verify() === after) { finish(); return } } catch {}
        if (!finished) await new Promise(r => setTimeout(r, 250))
      }
      if (!finished) finish(uncertain())
    }
    timer = setTimeout(() => finish(sent ? uncertain() : fail(504, 'HedgeDoc live sync timed out; no changes sent')), timeoutMs)
    try {
      ws = new WebSocket(url, { headers: { Cookie: cookie }, origin: new URL(base).origin, handshakeTimeout: 5000, maxPayload: 16 * 1024 * 1024, followRedirects: false })
      ws.on('error', () => finish(sent ? uncertain() : fail(502, 'HedgeDoc live connection failed; no changes sent')))
      ws.on('close', code => finish(sent ? uncertain() : fail(403, 'HedgeDoc rejected or closed the live session (code ' + code + '). Sign in with note edit permission; no changes sent.')))
      ws.on('open', () => {
        if (finished) return
        const request = () => { try { send('READY_REQUEST') } catch { finish(fail(502, 'HedgeDoc handshake failed; no changes sent')) } }
        readyTimer = setInterval(request, 400); request()
      })
      ws.on('message', (data, binary) => {
        if (finished || binary) return
        try {
          const message = JSON.parse(data.toString())
          if (message.type === 'READY_REQUEST') { send('READY_ANSWER'); answered = true; state(); return }
          if (message.type === 'READY_ANSWER') { peerReady = true; state(); return }
          if (message.type === 'PING') { send('PONG'); return }
          if (message.type !== 'NOTE_CONTENT_UPDATE' || !requested || sent) return
          if (!Array.isArray(message.payload) || !message.payload.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) throw fail(502, 'Invalid HedgeDoc live state; no changes sent')
          Y.applyUpdate(doc, Uint8Array.from(message.payload))
          const text = doc.getText('markdownContent')
          if (text.toString() !== before) throw fail(409, 'The live note changed. Reload Task mode and ask again; no changes sent.')
          const vector = Y.encodeStateVector(doc)
          doc.transact(() => { for (const e of ordered(edits)) { if (e.remove) text.delete(e.index, e.remove); if (e.insert) text.insert(e.index, e.insert) } })
          if (text.toString() !== after) throw fail(500, 'Live edit verification failed locally; no changes sent')
          const update = Array.from(Y.encodeStateAsUpdate(doc, vector))
          sent = true; send('NOTE_CONTENT_UPDATE', update)
          void check()
        } catch (error) { finish(sent ? uncertain() : error.statusCode ? error : fail(502, 'HedgeDoc live protocol failed; no changes sent')) }
      })
    } catch { finish(fail(502, 'Could not open HedgeDoc realtime connection; no changes sent')) }
  })
}
module.exports = { writeRealtime, loadDependencies, sessionCookie, difference, simulate, realtimeUrl }
