'use strict'

const crypto = require('node:crypto')
const { difference, simulate, sessionCookie } = require('./task-realtime')

function fail (statusCode, message) { throw Object.assign(new Error(message), { statusCode }) }
function digest (content) { return crypto.createHash('sha256').update(content).digest('hex') }
function eligible (summary, publicOnly) {
  return summary && summary.tags.some(t => t === 'task' || t === 'tasks') &&
    !summary.tags.includes('spec') && (!publicOnly || summary.publiclyVisible === true)
}
// Preserve exact line endings and ignore fenced examples and YAML metadata.
function scan (content) {
  const lines = content.match(/[^\n]*\n|[^\n]+$/g) || []
  let front = /^---\s*$/.test((lines[0] || '').trim()), fence = null
  const tasks = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].replace(/\r?\n$/, '')
    if (front) { if (i > 0 && /^---\s*$/.test(raw.trim())) front = false; continue }
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(raw)
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null
      continue
    }
    if (marker) { fence = marker[1]; continue }
    if (/^(?: {4}|\t)/.test(raw)) continue
    const m = /^(\s*[-*+]\s+\[)([ xX])(\]\s+)(.+?)([ \t]*)$/.exec(raw)
    if (m) tasks.push({ line: i + 1, text: m[4], done: m[2].toLowerCase() === 'x', parts: m })
  }
  return { lines, tasks, openBlock: Boolean(front || fence) }
}
function title (value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 300 || /[\x00-\x1f\x7f]/.test(value)) fail(400, 'Task text must be one line, 1–300 characters')
  return value.trim()
}
function validateOps (operations, tasks) {
  if (!Array.isArray(operations) || operations.length > 10) fail(400, 'At most 10 operations are allowed')
  const byLine = new Map(tasks.map(t => [t.line, t]))
  const used = new Set()
  return operations.map(op => {
    if (!op || typeof op !== 'object' || Array.isArray(op)) fail(400, 'Invalid operation')
    if (op.action === 'add') return { action: 'add', text: title(op.text) }
    if (!['complete', 'reopen', 'rename', 'delete'].includes(op.action) || !Number.isInteger(op.line) || !byLine.has(op.line)) fail(400, 'Operation refers to an invalid task line')
    if (used.has(op.line)) fail(400, 'Only one change per existing task in each plan')
    used.add(op.line)
    const result = { action: op.action, line: op.line }
    if (op.action === 'rename') result.text = title(op.text)
    return result
  })
}
function applyOps (content, operations, editRanges) {
  const { lines, tasks, openBlock } = scan(content)
  const ops = validateOps(operations, tasks)
  const byLine = new Map(tasks.map(t => [t.line, t]))
  const nl = content.includes('\r\n') ? '\r\n' : '\n'
  const additions = []
  const originalLines = lines.slice()
  for (const op of ops) {
    if (op.action === 'add') { if (openBlock) fail(409, 'Close the unfinished Markdown block before adding tasks'); additions.push('- [ ] ' + op.text); continue }
    const t = byLine.get(op.line), m = t.parts
    const old = lines[op.line - 1], ending = /\r?\n$/.exec(old)?.[0] || ''
    if (op.action === 'delete') {
      // Keep original indices stable across a multi-operation proposal. Refuse
      // nested/indented continuation content rather than orphaning it.
      const indent = /^ */.exec(old)[0].length
      let next = op.line
      while (next < originalLines.length && !originalLines[next].trim()) next++
      if (next < originalLines.length && (/^ *\t/.test(originalLines[next]) || /^ */.exec(originalLines[next])[0].length > indent)) fail(409, 'Task has indented content; remove it manually in HedgeDoc')
      lines[op.line - 1] = ''
      continue
    }
    const marker = op.action === 'complete' ? 'x' : op.action === 'reopen' ? ' ' : m[2]
    lines[op.line - 1] = m[1] + marker + m[3] + (op.action === 'rename' ? op.text : m[4]) + m[5] + ending
  }
  let result = lines.join('')
  let offset = 0
  if (editRanges) for (let i = 0; i < originalLines.length; i++) {
    const edit = difference(originalLines[i], lines[i], offset)
    if (edit) editRanges.push(edit)
    offset += originalLines[i].length
  }
  if (additions.length) {
    const append = (result && !result.endsWith('\n') ? nl : '') + nl + additions.join(nl) + nl
    if (editRanges) editRanges.push({ index: content.length, remove: 0, insert: append })
    result += append
  }
  if (editRanges && simulate(content, editRanges) !== result) fail(500, 'Task edit ranges did not match the proposal')
  return result
}
function createHandler ({ hdFetchJson, writeRealtime, taskNoteSummary, readJsonBody, sendJson, invalidate }) {
  let writing = false
  async function notes (publicOnly) {
    const owned = await hdFetchJson('/api/v2/me/notes')
    if (!Array.isArray(owned)) fail(502, 'Invalid HedgeDoc note listing')
    return owned.map(taskNoteSummary).filter(n => eligible(n, publicOnly))
  }
  async function snapshot (id, publicOnly) {
    if (typeof id !== 'string' || !id || id.length > 200) fail(400, 'Select a task note')
    const note = (await notes(publicOnly)).find(n => n.id === id)
    if (!note) fail(404, 'Task note is not owned, not task-tagged, or not visible')
    const raw = await hdFetchJson('/api/v2/notes/' + encodeURIComponent(id))
    if (!raw || typeof raw.content !== 'string' || !raw.metadata || !eligible(taskNoteSummary(raw.metadata), publicOnly)) fail(404, 'Task note is unavailable')
    return { note, content: raw.content, revision: digest(raw.content), tasks: scan(raw.content).tasks.map(({ line, text, done }) => ({ line, text, done })) }
  }
  return async (req, res, u) => {
    const toggle = u.pathname === '/api/tasks/toggle'
    if (!toggle && !u.pathname.startsWith('/api/tasks/chat/')) return false
    const reply = (status, body) => sendJson(res, status, body, { 'cache-control': 'no-store' })
    try {
      const publicOnly = u.searchParams.get('public') !== 'false'
      if (toggle) {
        if (req.method !== 'POST') fail(405, 'Expected POST')
        if (writing) fail(409, 'Another task change is in progress')
        writing = true
        try {
          const input = await readJsonBody(req)
          if (typeof input.noteId !== 'string' || !input.noteId || !Number.isInteger(input.line) || typeof input.raw !== 'string' || typeof input.done !== 'boolean') fail(400, 'Invalid task toggle')
          const note = (await hdFetchJson('/api/v2/me/notes')).map(taskNoteSummary).find(n => n && n.id === input.noteId)
          if (!note || (publicOnly && !note.publiclyVisible)) fail(404, 'Task note is not available')
          const raw = await hdFetchJson('/api/v2/notes/' + encodeURIComponent(input.noteId))
          if (!raw || typeof raw.content !== 'string' || !raw.metadata || !taskNoteSummary(raw.metadata) || (publicOnly && !taskNoteSummary(raw.metadata).publiclyVisible)) fail(404, 'Task note is not available')
          const parsed = scan(raw.content)
          const line = parsed.lines[input.line - 1]?.replace(/\r?\n$/, '')
          if (line !== input.raw || !parsed.tasks.some(t => t.line === input.line)) fail(409, 'Task changed; reload Task mode')
          const edits = [], content = applyOps(raw.content, [{ action: input.done ? 'complete' : 'reopen', line: input.line }], edits)
          if (content !== raw.content) {
            try { await writeRealtime({ noteId: input.noteId, cookie: sessionCookie(req.headers?.cookie), before: raw.content, after: content, edits }) } finally { invalidate() }
          }
          reply(200, { ok: true, noteId: input.noteId, line: input.line, done: input.done })
        } finally { writing = false }
      } else if (req.method === 'GET' && u.pathname === '/api/tasks/chat/notes') {
        reply(200, { notes: (await notes(publicOnly)).map(n => ({ id: n.id, title: n.title })) })
      } else if (req.method === 'GET' && u.pathname === '/api/tasks/chat/snapshot') {
        const s = await snapshot(u.searchParams.get('noteId'), publicOnly)
        reply(200, { note: s.note, revision: s.revision, tasks: s.tasks })
      } else if (req.method === 'POST' && u.pathname === '/api/tasks/chat/apply') {
        if (writing) fail(409, 'Another task chat change is in progress')
        writing = true
        try {
          const input = await readJsonBody(req)
          const s = await snapshot(input.noteId, publicOnly)
          if (s.revision !== input.revision) fail(409, 'The note changed. Ask again before applying changes.')
          const edits = [], content = applyOps(s.content, input.operations, edits)
          if (content !== s.content) {
            // Recheck ownership/visibility and content; the live writer checks again after sync.
            const check = await hdFetchJson('/api/v2/notes/' + encodeURIComponent(input.noteId))
            if (!check || check.content !== s.content || !eligible(taskNoteSummary(check.metadata || {}), publicOnly)) fail(409, 'The note changed. Ask again.')
            try { await writeRealtime({ noteId: input.noteId, cookie: sessionCookie(req.headers?.cookie), before: s.content, after: content, edits }) } finally { invalidate() }
          }
          reply(200, { ok: true, changed: content !== s.content })
        } finally { writing = false }
      } else fail(404, 'Unknown task chat endpoint')
    } catch (e) { reply(e.statusCode || 502, { error: e.statusCode ? e.message : 'Task note request failed: ' + e.message }) }
    return true
  }
}
module.exports = { createHandler, scan, applyOps, validateOps }
