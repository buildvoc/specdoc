#!/usr/bin/env node
'use strict'

const fs = require('fs')
const http = require('http')
const path = require('path')
const crypto = require('crypto')
const { spawn, execFileSync } = require('child_process')
const { scanCritic, resolvedText, escapeCriticText, SUGGESTION_TYPES, RESOLVED_MARK } = require('./critic-markup')

const ROOT = path.resolve(__dirname, '..')
const ENV_FILE = process.env.SPECDOC_ENV_FILE || path.join(ROOT, '.env')

function loadEnvFile (file) {
  try {
    const text = fs.readFileSync(file, 'utf8')
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim()
      if (!line || line.startsWith('#')) continue
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line)
      if (!m || process.env[m[1]] != null) continue
      let value = m[2].trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
      process.env[m[1]] = value
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
}

loadEnvFile(ENV_FILE)

const HOST = process.env.SPECDOC_BOARD_HOST || '0.0.0.0'
const PORT = Number(process.env.SPECDOC_BOARD_PORT || 8080)
const SOURCE = String(process.env.SPECDOC_BOARD_SOURCE || process.env.SPECDOC_URL || 'http://127.0.0.1:8081').replace(/\/$/, '')
const PUBLIC_ONLY = String(process.env.SPECDOC_BOARD_PUBLIC_ONLY || 'true').toLowerCase() !== 'false'
const TITLE = process.env.SPECDOC_BOARD_TITLE || 'SpecDoc'
const CACHE_SECONDS = Math.max(1, Number(process.env.SPECDOC_BOARD_CACHE_SECONDS || 10))
const FETCH_TIMEOUT_MS = Math.max(1000, Number(process.env.SPECDOC_BOARD_FETCH_TIMEOUT_MS || 10000))
const HERMES_HOST = process.env.SPECDOC_HERMES_HOST || 'hp@192.168.1.99'
const HERMES_DIR = process.env.SPECDOC_HERMES_DIR || '/data/projects/hedgedoc-hermes'
const HERMES_LOG = process.env.SPECDOC_HERMES_LOG || path.join(ROOT, 'logs', 'hermes-board.log')
let hermesRunPid = null

const GH = '/data/projects/github-cli/bin/gh'
const GITHUB_REPO = 'buildvoc/specdoc'
const REGISTRY_FILE = path.join(ROOT, 'projects', 'registry.json')
const GH_ENV = {
  ...process.env,
  HOME: process.env.HOME || '/home/hp',
  GH_CONFIG_DIR: '/home/hp/.config/gh'
}

function projectForNamespace (namespace) {
  const ns = String(namespace || '').trim()
  if (!ns || ns === 'local/specs') {
    return { namespace: 'local/specs', repo: GITHUB_REPO, sourcePath: ROOT }
  }

  try {
    const registry = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'))
    const project = registry.projects && registry.projects[ns]
    if (project) {
      const repo = String(project.githubRepo || '').trim()
      if (!repo) throw new Error(`Project ${ns} has no githubRepo`)
      return {
        namespace: ns,
        repo,
        sourcePath: String(project.sourcePath || ROOT)
      }
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }

  throw new Error(`Unknown project namespace: ${ns}`)
}

function ghRun (args) {
  return execFileSync(GH, args, {
    encoding: 'utf8',
    env: GH_ENV,
    timeout: 20000,
    maxBuffer: 1024 * 1024
  }).trim()
}

function loadIssues (repo, state = 'open') {
  const value = ghRun([
    'issue', 'list',
    '--repo', repo,
    '--state', state,
    '--limit', '50',
    '--json', 'number,title,state,url,createdAt,updatedAt'
  ])

  return value ? JSON.parse(value) : []
}


const LLM_STATE_FILE = path.join(ROOT, 'llm-review', 'state.json')

function readLlmState () {
  try {
    const value = JSON.parse(fs.readFileSync(LLM_STATE_FILE, 'utf8'))
    return value && typeof value === 'object' ? value : {}
  } catch (e) {
    if (e.code !== 'ENOENT') console.error(`LLM state read failed: ${e.message}`)
    return {}
  }
}

function writeLlmState (state) {
  fs.mkdirSync(path.dirname(LLM_STATE_FILE), { recursive: true })
  const tmp = `${LLM_STATE_FILE}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`)
  fs.renameSync(tmp, LLM_STATE_FILE)
}

function llmTaskId (specId, raw, ordinal) {
  return crypto.createHash('sha256').update(`${specId}\n${ordinal}\n${raw}`).digest('hex').slice(0, 20)
}

function llmInstruction (message) {
  const text = String(message || '').trim()
  const match = /(?:^|\s)@llm\b[:\s-]*(.*)$/i.exec(text)
  return match ? String(match[1] || '').trim() : ''
}

function llmActionFromInstruction (instruction) {
  const match = /^\s*(milestone|bug|fix|feat|feature)\s*:\s*/i.exec(instruction)
  if (!match) return 'feature'
  const value = match[1].toLowerCase()
  if (value === 'milestone') return 'milestone'
  if (value === 'bug' || value === 'fix') return 'bug'
  return 'feature'
}

function stripLlmActionPrefix (instruction) {
  return String(instruction || '').replace(/^\s*(milestone|bug|fix|feat|feature)\s*:\s*/i, '').trim()
}

async function collectLlmTasks (namespace = '') {
  const data = await loadSpecs(true)
  const state = readLlmState()
  let stateChanged = false
  const selectedNamespace = String(namespace || '').trim()
  const tasks = []

  for (const summary of data.specs) {
    if (selectedNamespace && summary.namespace !== selectedNamespace) continue

    let spec
    try {
      spec = await loadCriticSpec(summary.id)
    } catch (e) {
      console.error(`@llm task scan failed for ${summary.id}: ${e.message}`)
      continue
    }

    const spans = scanCritic(spec.body || '')
    for (let spanIndex = 0; spanIndex < spans.length; spanIndex++) {
      const span = spans[spanIndex]
      if (span.type !== 'comment' || span.resolved) continue

      const messages = Array.isArray(span.messages) && span.messages.length
        ? span.messages
        : [{ author: '', text: span.content || '' }]

      for (let messageIndex = 0; messageIndex < messages.length; messageIndex++) {
        const instructionRaw = llmInstruction(messages[messageIndex] && messages[messageIndex].text)
        if (!instructionRaw) continue

        const legacyOrdinal = spanIndex * 1000 + messageIndex
        const legacyId = llmTaskId(summary.id, span.raw || instructionRaw, legacyOrdinal)
        const ordinal = messageIndex
        const stableText = String((messages[messageIndex] && messages[messageIndex].text) || instructionRaw)
        const id = llmTaskId(summary.id, stableText, ordinal)
        if (!state[id] && state[legacyId]) {
          state[id] = state[legacyId]
          stateChanged = true
        }
        const record = state[id] || {}
        if (record.status === 'dismissed' || record.status === 'completed') continue

        const project = projectForNamespace(summary.namespace)
        const action = record.action || llmActionFromInstruction(instructionRaw)
        const instruction = stripLlmActionPrefix(instructionRaw)
        const defaultTitle = (`${action === 'bug' ? 'Fix' : action === 'milestone' ? 'Milestone' : 'Feature'}: ${instruction || summary.title}`)
          .replace(/\s+/g, ' ')
          .slice(0, 160)

        tasks.push({
          id,
          status: record.status || 'pending-approval',
          action,
          instruction,
          title: record.title || defaultTitle,
          githubUrl: record.githubUrl || null,
          approvedAt: record.approvedAt || null,
          specId: summary.id,
          specTitle: summary.title || summary.id,
          namespace: summary.namespace || '',
          projectName: summary.projectName || summary.namespace || '',
          repo: project.repo,
          sourcePath: project.sourcePath,
          line: span.line || null
        })
      }
    }
  }

  if (stateChanged) writeLlmState(state)
  return tasks
}

async function findLlmTask (id) {
  const tasks = await collectLlmTasks('')
  return tasks.find(task => task.id === id) || null
}

function createApprovedLlmGithubWork (task, input) {
  const project = projectForNamespace(task.namespace)
  const action = ['bug', 'feature', 'milestone'].includes(String(input.action || ''))
    ? String(input.action)
    : task.action
  const title = String(input.title || task.title || '').trim().slice(0, 200)
  const description = String(input.description || task.instruction || '').trim()

  if (!title) throw new Error('title is required')
  if (!description) throw new Error('description is required')

  if (action === 'milestone') {
    const raw = ghRun([
      'api', '--method', 'POST', `repos/${project.repo}/milestones`,
      '-f', `title=${title}`, '-f', `description=${description}`
    ])
    const created = JSON.parse(raw)
    return { action, title, url: created.html_url || `https://github.com/${project.repo}/milestones` }
  }

  const body = [
    '## @llm task', '', description, '', '## SpecDoc context', '',
    '- Human approved: yes',
    `- Task type: ${action}`,
    `- Specification: ${task.specTitle}`,
    `- Spec ID: ${task.specId}`,
    `- Namespace: ${task.namespace}`,
    `- Repository: ${project.repo}`,
    `- Source path: ${project.sourcePath}`,
    task.line ? `- Review line: ${task.line}` : null,
    '', '> Created only after explicit human approval in SpecBoard.'
  ].filter(value => value != null).join('\n')

  const result = ghRun(['issue', 'create', '--repo', project.repo, '--title', title, '--body', body])
  const url = result.split(/\r?\n/).find(line => line.startsWith('https://github.com/')) || result
  return { action, title, url }
}

const STATUSES = [
  ['draft', 'Draft'],
  ['ready-for-review', 'Ready for review'],
  ['in-review', 'In review'],
  ['approved', 'Approved'],
  ['implemented', 'Implemented']
]

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error('SPECDOC_BOARD_PORT must be 1..65535')

let cache = { expires: 0, at: null, specs: [] }
let markdownTaskCache = { expires: 0, at: null, tasks: [] }

const REFRESH_SCRIPT = path.join(ROOT, 'refresh-specdoc-board.sh')
const REFRESH_LOG = path.join(ROOT, 'logs', 'specdoc-refresh.log')
const REFRESH_STATE = path.join(ROOT, 'logs', 'specdoc-refresh.state')
const REFRESH_HISTORY = path.join(ROOT, 'logs', 'specdoc-refresh-history.log')
let refreshPid = null

function esc (value) {
  return String(value == null ? '' : value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

async function sourceJson (pathname, timeoutMs = FETCH_TIMEOUT_MS) {
  const get = () => sourceGetOnce(pathname, timeoutMs)
  if (pathname.startsWith('/api/builds?discovery=')) return get()
  return require('./discovery-wait').readPage(get)
}

async function sourceGetOnce (pathname, timeoutMs) {
  const res = await fetch(`${SOURCE}${pathname}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs)
  })
  const text = await res.text()
  if (res.status === 429) throw require('./discovery-wait').adapterRateLimit(res,text)
  if (!res.ok) throw new Error(`adapter ${pathname}: HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`)
  return text ? JSON.parse(text) : null
}

async function sourcePostJson (pathname, payload) {
  const res = await fetch(`${SOURCE}${pathname}`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json'
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  })
  const text = await res.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch {}
  if (!res.ok) {
    const message = data && data.error ? data.error : (text ? text.slice(0, 240) : `HTTP ${res.status}`)
    const error = new Error(message)
    error.statusCode = res.status
    throw error
  }
  return data
}

async function loadCriticSpec (id) {
  const data = await sourceJson(`/api/specs/${encodeURIComponent(id)}`)
  const spec = data && data.spec ? data.spec : data
  if (!spec || typeof spec.body !== 'string') throw new Error('adapter did not return specification body')
  return spec
}

function criticOrdinal (spans, index) {
  let ordinal = 0
  for (let i = 0; i < index; i++) {
    if (spans[i].raw === spans[index].raw) ordinal++
  }
  return ordinal
}

function criticReviewPayload (spec) {
  const spans = scanCritic(spec.body || '')
  const review = []

  spans.forEach((span, index) => {
    if (span.type !== 'comment' && !SUGGESTION_TYPES.includes(span.type)) return
    review.push({
      type: span.type,
      raw: span.raw,
      ordinal: criticOrdinal(spans, index),
      line: span.line || null,
      endLine: span.endLine || null,
      resolved: !!span.resolved,
      messages: Array.isArray(span.messages) ? span.messages : [],
      content: span.content || '',
      oldText: span.oldText || '',
      newText: span.newText || ''
    })
  })

  return {
    id: spec.id,
    title: spec.title || spec.id,
    review
  }
}

function contextualReplacement (text, span, replacement) {
  const widths = [0, 40, 120, 400, 1200, text.length]

  for (const width of widths) {
    const start = Math.max(0, span.from - width)
    const end = Math.min(text.length, span.to + width)
    const oldText = text.slice(start, end)

    if (!oldText) continue
    if (text.indexOf(oldText) !== text.lastIndexOf(oldText)) continue

    const newText =
      text.slice(start, span.from) +
      replacement +
      text.slice(span.to, end)

    return { oldText, newText }
  }

  throw new Error('CriticMarkup span is ambiguous')
}

async function applyCriticAction (id, input) {
  const spec = await loadCriticSpec(id)
  const text = spec.body
  const spans = scanCritic(text)
  const raw = String(input.raw || '')
  const ordinal = Math.max(0, Number(input.ordinal) || 0)
  const matches = spans.filter(span => span.raw === raw)
  const span = matches[ordinal]

  if (!span) {
    const error = new Error('Review changed; reload the review panel')
    error.statusCode = 409
    throw error
  }

  const action = String(input.action || '')
  let replacement

  if (action === 'reply') {
    if (span.type !== 'comment') {
      const error = new Error('Replies apply only to comments')
      error.statusCode = 400
      throw error
    }
    const reply = String(input.text || '').trim()
    if (!reply) {
      const error = new Error('Reply is required')
      error.statusCode = 400
      throw error
    }
    if (reply.length > 4000) {
      const error = new Error('Reply is too long')
      error.statusCode = 400
      throw error
    }
    replacement = span.raw + `{>>${escapeCriticText(reply)}<<}`
  } else if (action === 'resolve') {
    if (span.type !== 'comment') {
      const error = new Error('Resolve applies only to comments')
      error.statusCode = 400
      throw error
    }
    if (span.resolved) return { ok: true, unchanged: true }
    replacement = span.raw + `{>>${RESOLVED_MARK}<<}`
  } else if (action === 'accept' || action === 'reject') {
    if (!SUGGESTION_TYPES.includes(span.type)) {
      const error = new Error('Accept/reject applies only to insert/delete/substitute suggestions')
      error.statusCode = 400
      throw error
    }
    replacement = resolvedText(span, action === 'accept')
  } else {
    const error = new Error('Unknown review action')
    error.statusCode = 400
    throw error
  }

  const change = contextualReplacement(text, span, replacement)
  await sourcePostJson(`/api/specs/${encodeURIComponent(id)}/update`, {
    old_text: change.oldText,
    new_text: change.newText
  })

  cache.expires = 0
  return { ok: true }
}

async function loadSpecs (fresh = false) {
  if (!fresh && Date.now() < cache.expires) return cache
  const data = await sourceJson(`/api/specs${PUBLIC_ONLY ? '?public=true' : ''}`)
  if (!data || !Array.isArray(data.specs)) throw new Error('adapter returned an invalid /api/specs response')
  cache = {
    expires: Date.now() + CACHE_SECONDS * 1000,
    at: data.at || new Date().toISOString(),
    specs: data.specs
  }
  return cache
}

function filterSpecs (specs, params) {
  const q = String(params.get('q') || '').trim().toLowerCase()
  const status = String(params.get('status') || '').trim()
  const ns = String(params.get('ns') || '').trim()
  return specs.filter(spec => {
    if (status && spec.status !== status) return false
    if (ns && spec.namespace !== ns) return false
    if (!q) return true
    const haystack = [spec.title, spec.abstract, spec.author, spec.namespace, ...(spec.tags || [])].join(' ').toLowerCase()
    return q.split(/\s+/).every(word => haystack.includes(word))
  })
}

async function loadMarkdownTasks (fresh = false) {
  if (!fresh && Date.now() < markdownTaskCache.expires) return markdownTaskCache
  const data = await sourceJson(`/api/tasks${PUBLIC_ONLY ? '?public=true' : ''}`, Math.max(FETCH_TIMEOUT_MS, 30000))
  if (!data || !Array.isArray(data.tasks)) throw new Error('adapter returned an invalid /api/tasks response')
  markdownTaskCache = {
    expires: Date.now() + CACHE_SECONDS * 1000,
    at: data.at || new Date().toISOString(),
    tasks: data.tasks
  }
  return markdownTaskCache
}

function filterMarkdownTasks (tasks, params) {
  const q = String(params.get('q') || '').trim().toLowerCase()
  const status = String(params.get('status') || '').trim()
  const ns = String(params.get('ns') || '').trim()
  const list = String(params.get('list') || '')
  return tasks.filter(task => {
    if (list && task.noteId !== list) return false
    if (status && task.status !== status) return false
    if (ns && task.namespace !== ns) return false
    if (!q) return true
    const haystack = [task.text, task.noteTitle, task.projectName, task.namespace].join(' ').toLowerCase()
    return q.split(/\s+/).every(word => haystack.includes(word))
  })
}

function relativeTime (value) {
  const when = new Date(value).getTime()
  if (!Number.isFinite(when)) return ''
  const seconds = Math.max(0, Math.floor((Date.now() - when) / 1000))
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

function pidAlive (pid) {
  if (!pid) return false
  try {
    process.kill(Number(pid), 0)
    return true
  } catch {
    return false
  }
}

function detectRefreshPid () {
  if (refreshPid && pidAlive(refreshPid)) return refreshPid

  try {
    const out = execFileSync(
      '/usr/bin/pgrep',
      ['-f', 'bash /data/projects/specdoc/refresh-specdoc(-board)?\\.sh'],
      { encoding: 'utf8' }
    ).trim()

    for (const value of out.split(/\s+/)) {
      const pid = Number(value)
      if (pid && pid !== process.pid && pidAlive(pid)) {
        refreshPid = pid
        return pid
      }
    }
  } catch {}

  refreshPid = null
  return null
}

function refreshRunning () {
  return Boolean(detectRefreshPid())
}

function processElapsed (pid) {
  try {
    const value = execFileSync(
      '/usr/bin/ps',
      ['-o', 'etimes=', '-p', String(pid)],
      { encoding: 'utf8' }
    ).trim()
    return Math.max(0, Number(value) || 0)
  } catch {
    return 0
  }
}

function processStage (pid) {
  try {
    const value = execFileSync(
      '/usr/bin/pgrep',
      ['-a', '-P', String(pid)],
      { encoding: 'utf8' }
    )

    if (/main\.py/.test(value)) return ['PocketFlow · generating specifications', 10]
    if (/git_changes\.py/.test(value)) return ['Git · describing repository changes', 78]
    if (/publish-specs\.sh/.test(value)) return ['HedgeDoc · publishing specifications', 88]
  } catch {}

  return ['Refresh running', 5]
}

function expectedRefreshSeconds (source) {
  try {
    const lines = fs.readFileSync(REFRESH_HISTORY, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)

    let values = lines
      .map(line => line.split('\t'))
      .filter(parts => parts.length >= 2 && (!source || parts.slice(1).join('\t') === source))
      .map(parts => Number(parts[0]))
      .filter(value => Number.isFinite(value) && value > 0)

    if (!values.length) {
      values = lines
        .map(line => Number(line.split('\t')[0]))
        .filter(value => Number.isFinite(value) && value > 0)
    }

    values = values.slice(-5)
    if (values.length) return Math.round(values.reduce((a, b) => a + b, 0) / values.length)
  } catch {}

  return 900
}

function readRefreshState () {
  try {
    const parts = fs.readFileSync(REFRESH_STATE, 'utf8').trim().split('\t')
    if (parts.length >= 8) {
      return {
        status: parts[0],
        pid: Number(parts[1]) || null,
        started: Number(parts[2]) || 0,
        phase: parts[3],
        baseProgress: Number(parts[4]) || 0,
        source: parts[5],
        ended: Number(parts[6]) || 0,
        exitCode: Number(parts[7]) || 0
      }
    }
  } catch {}
  return null
}

function refreshStatus () {
  const state = readRefreshState()
  const detectedPid = detectRefreshPid()

  if (state && state.status === 'running' && pidAlive(state.pid)) {
    const now = Math.floor(Date.now() / 1000)
    const elapsed = Math.max(0, now - state.started)
    const expected = expectedRefreshSeconds(state.source)
    let progress = state.baseProgress

    if (/PocketFlow/.test(state.phase)) {
      progress = Math.max(10, Math.min(74, Math.round((elapsed / expected) * 75)))
    }

    return {
      status: 'running',
      pid: state.pid,
      phase: state.phase,
      progress,
      elapsedSeconds: elapsed,
      etaSeconds: elapsed < expected ? expected - elapsed : null,
      overEstimate: elapsed >= expected,
      source: state.source
    }
  }

  // Detect a refresh that started before this progress system was installed.
  if (detectedPid) {
    const elapsed = processElapsed(detectedPid)
    const [phase, baseProgress] = processStage(detectedPid)
    const expected = expectedRefreshSeconds(null)
    let progress = baseProgress

    if (/PocketFlow/.test(phase)) {
      progress = Math.max(10, Math.min(74, Math.round((elapsed / expected) * 75)))
    }

    return {
      status: 'running',
      pid: detectedPid,
      phase,
      progress,
      elapsedSeconds: elapsed,
      etaSeconds: elapsed < expected ? expected - elapsed : null,
      overEstimate: elapsed >= expected,
      source: null
    }
  }

  if (state && (state.status === 'complete' || state.status === 'failed' || state.status === 'stopped')) {
    return {
      status: state.status,
      pid: state.pid,
      phase: state.phase,
      progress: state.status === 'complete' ? 100 : state.baseProgress,
      elapsedSeconds: state.ended && state.started ? Math.max(0, state.ended - state.started) : 0,
      etaSeconds: 0,
      source: state.source,
      exitCode: state.exitCode
    }
  }

  return {
    status: 'idle',
    phase: 'Idle',
    progress: 0,
    elapsedSeconds: 0,
    etaSeconds: null
  }
}

function reviewCommentsHtml (spec) {
  const comments = Number(spec.comments || 0)
  const suggestions = Number(spec.suggestions || 0)
  if (!comments && !suggestions) return ''

  const parts = []
  if (comments) parts.push(`${comments} comment${comments === 1 ? '' : 's'}`)
  if (suggestions) parts.push(`${suggestions} suggestion${suggestions === 1 ? '' : 's'}`)

  return `<details class="review-comments" data-review-id="${esc(spec.id)}">
    <summary>Review · ${esc(parts.join(' · '))}</summary>
    <div class="review-comment-list" data-review-loaded="0">Open to load review…</div>
  </details>`
}

function card (spec) {
  const tags = (spec.tags || []).filter(tag => tag !== 'spec' && tag !== spec.status)
  return `<article class="card" data-status="${esc(spec.status)}">
    <h3><a class="title" href="${esc(spec.url)}" target="_blank" rel="noopener">${esc(spec.title)}</a></h3>
    ${spec.abstract ? `<p class="abstract">${esc(spec.abstract)}</p>` : ''}
    <div class="card-meta">
      <span class="ns">${esc(spec.namespace || '')}</span>
      ${tags.map(tag => `<span class="tag">${esc(tag)}</span>`).join('')}
      ${spec.publiclyVisible === true ? '<span class="public">public</span>' : ''}
      ${spec.author ? `<span>${esc(spec.author)}</span>` : ''}
      ${spec.changed ? `<time datetime="${esc(spec.changed)}" title="${esc(spec.changed)}">${esc(relativeTime(spec.changed))}</time>` : ''}
    </div>
    ${reviewCommentsHtml(spec)}
  </article>`
}

function page (specs, params, sourceAt) {
  const q = String(params.get('q') || '')
  const statusFilter = String(params.get('status') || '')
  const selectedNamespace = String(params.get('ns') || '').trim()
  let refreshPath = ROOT
  if (selectedNamespace) {
    try {
      refreshPath = projectForNamespace(selectedNamespace).sourcePath
    } catch {}
  }
  let registeredNamespaces = []
  try {
    const registry = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'))
    registeredNamespaces = Object.keys(registry.projects || {})
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('Project registry read failed:', e.message)
  }

  const namespaces = [...new Set([
    ...registeredNamespaces,
    ...specs.map(s => s.namespace).filter(Boolean),
    'local/specs'
  ])].sort()
  const visible = filterSpecs(specs, params)
  const buckets = new Map(STATUSES.map(([key]) => [key, []]))
  for (const spec of visible) (buckets.get(spec.status) || buckets.get('draft')).push(spec)
  for (const bucket of buckets.values()) bucket.sort((a, b) => String(b.changed || '').localeCompare(String(a.changed || '')))
  const cols = STATUSES.map(([key, label]) => {
    const cards = buckets.get(key).map(card).join('')
    return `<section class="col" data-status="${esc(key)}">
      <h2><span class="status-dot" aria-hidden="true"></span>${esc(label)} <span class="count">${buckets.get(key).length}</span></h2>
      ${cards || '<p class="empty">No specs in this stage.</p>'}
    </section>`
  }).join('')
  const options = namespaces.map(ns => {
    const spec = specs.find(s => s.namespace === ns)
    const label = ns === 'local/specs' ? 'SpecDoc' : (spec?.projectName || ns)
    return `<option value="${esc(ns)}"${params.get('ns') === ns ? ' selected' : ''}>${esc(label)}</option>`
  }).join('')
  const statusOptions = STATUSES.map(([key, label]) => `<option value="${esc(key)}"${statusFilter === key ? ' selected' : ''}>${esc(label)}</option>`).join('')
  const issueSpecs = params.get('ns')
    ? specs.filter(spec => spec.namespace === params.get('ns'))
    : specs
  const issueSpecOptions = issueSpecs.map(spec => {
    const title = spec.title || spec.id || 'Specification'
    return `<option value="${esc(title)}">${esc(title)}</option>`
  }).join('')

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Specifications</title><link rel="stylesheet" href="/assets/ui.css"><link rel="stylesheet" href="/assets/board.css">
<style>.readonly-badge,.public{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;background:var(--success-soft);color:var(--success);font-size:12px}.abstract{margin:0;color:var(--muted);font-size:13px}.tag{padding:1px 5px;border-radius:4px;background:var(--lane)}.board{align-items:stretch}.col{max-width:340px}.empty{color:var(--muted);font-size:13px}.footer-note{margin-top:24px;color:var(--muted);font-size:12px}.toolbar select{min-width:160px}.refresh-form{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 18px;border-bottom:1px solid var(--border)}.refresh-form input{width:min(560px,55vw);padding:6px 8px}.refresh-monitor{display:flex;align-items:center;gap:8px;min-width:340px}.refresh-monitor progress{width:150px;height:12px}#refresh-status{font-size:12px;font-weight:600}#refresh-detail{font-size:12px;color:var(--muted)}#refresh-stop-button{border-color:var(--danger,#b42318);color:var(--danger,#b42318)}
.issues-panel{
  margin:16px 0;
  padding:16px;
  border:1px solid var(--border);
  border-radius:8px;
  background:var(--surface);
}
.issues-heading{
  display:flex;
  justify-content:space-between;
  align-items:center;
  gap:12px;
  margin-bottom:12px;
}
.issues-heading h2{
  margin:0 0 3px 0;
}
.issue-heading-actions{
  display:flex;
  gap:8px;
  align-items:center;
  flex-wrap:wrap;
}
#github-connection-status{
  display:block;
  margin-top:3px;
}
.issue-form{
  display:grid;
  grid-template-columns:2fr 1fr 2fr auto;
  gap:8px;
  margin-bottom:14px;
}
.issue-form textarea{
  grid-column:1 / -2;
  resize:vertical;
}
.issues-list{
  display:flex;
  flex-direction:column;
  gap:6px;
}
.issue-row{
  display:flex;
  align-items:center;
  gap:8px;
  padding:7px 0;
  border-top:1px solid var(--border);
}
.issue-state{
  display:inline-flex;
  min-width:54px;
  justify-content:center;
  padding:2px 6px;
  border-radius:999px;
  font-size:11px;
  font-weight:600;
}
.issue-state.open{
  background:var(--success-soft);
  color:var(--success);
}
.issue-state.closed{
  background:var(--lane);
  color:var(--muted);
}
.issue-number{
  color:var(--muted);
  font-size:12px;
}
.issue-row a{
  text-decoration:none;
}
@media(max-width:900px){
  .issue-form{
    grid-template-columns:1fr;
  }
  .issue-form textarea{
    grid-column:auto;
  }
}


.review-comments{margin-top:.65rem;border-top:1px solid rgba(127,127,127,.25);padding-top:.5rem}
.review-comments summary{cursor:pointer;font-size:.86rem;font-weight:600}
.review-comment-list{margin-top:.5rem;display:grid;gap:.55rem}
.review-item{padding:.55rem .65rem;border:1px solid var(--border);border-radius:8px;background:rgba(127,127,127,.06)}
.review-item-head{display:flex;gap:.5rem;align-items:center;font-size:.76rem;color:var(--muted);margin-bottom:.35rem}
.review-message{white-space:pre-wrap;font-size:.84rem;line-height:1.4;margin:.25rem 0}
.review-author{font-weight:600}
.review-actions{display:flex;gap:.4rem;margin-top:.45rem}
.review-actions button{font-size:.76rem;padding:.25rem .5rem}
.review-resolved{opacity:.65}
.review-suggestion pre{white-space:pre-wrap;word-break:break-word;margin:.35rem 0;font-size:.8rem}
.review-error{color:var(--danger,#b42318)}

.llm-task-list{display:grid;gap:10px}
.llm-task-card{border:1px solid var(--border);border-radius:8px;padding:10px;background:var(--surface)}
.llm-task-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:6px}
.llm-task-status{font-size:12px;padding:1px 6px;border-radius:999px;background:var(--lane)}
.llm-task-instruction{white-space:pre-wrap;margin:6px 0 10px}
.llm-task-form{display:grid;grid-template-columns:140px 1fr;gap:7px}
.llm-task-form textarea{grid-column:1/-1;min-height:70px}
.llm-task-actions{grid-column:1/-1;display:flex;gap:8px;align-items:center}
.llm-task-approved{border-color:var(--success)}
</style>
</head><body class="board-page">
${sharedNavbar('specs')}
<form class="refresh-form" onsubmit="refreshSpecs(event,this)">
  <label for="refresh-path">Code path</label>
  <input id="refresh-path" name="path" type="text" value="${esc(refreshPath)}" spellcheck="false">
  <button id="refresh-button" type="submit">Refresh specs</button>
  <button id="refresh-stop-button" type="button" disabled onclick="stopRefresh()">Stop refresh</button>
  <div class="refresh-monitor">
    <progress id="refresh-progress" max="100" value="0"></progress>
    <span id="refresh-status">Idle</span>
    <span id="refresh-detail"></span>
  </div>
</form>
<main><div class="page-heading"><div><h1>Specifications</h1><p class="context">${PUBLIC_ONLY ? 'Publicly visible HedgeDoc 2 specs' : 'HedgeDoc 2 specs'}</p></div></div>
<form class="toolbar" method="get" action="/"><div class="search"><input type="search" name="q" value="${esc(q)}" placeholder="Filter these specs" aria-label="Filter these specs"></div>
<label>Project <select name="ns"><option value="">All projects</option>${options}</select></label>
<label>Stage <select name="status"><option value="">All stages</option>${statusOptions}</select></label>
<button type="submit">Apply</button><a class="button" href="/">Clear</a></form>


<div class="board-summary"><span>${visible.length} ${visible.length === 1 ? 'spec' : 'specs'}</span><span>Adapter snapshot: ${esc(sourceAt || 'unknown')}</span></div>
<div class="board">${cols}</div>
<section class="issues-panel">
  <div class="issues-heading">
    <div>
      <h2>GitHub Issues</h2>
      <span id="issue-counts">Loading…</span>
      <span id="github-connection-status" class="context"></span>
    </div>
    <div class="issue-heading-actions">
      <button id="github-validate-button" type="button" onclick="validateGithubConnection()">Validate GitHub</button>
      <button type="button" onclick="loadIssues()">Refresh issues</button>
    </div>
  </div>

  <form id="issue-form" class="issue-form" onsubmit="createIssue(event,this)">
    <input
      id="issue-title"
      name="title"
      type="text"
      placeholder="Issue title"
      required
    >

    <select name="type">
      <option value="bug">Bug</option>
      <option value="spec-gap">Spec gap</option>
      <option value="feature">Feature</option>
      <option value="documentation">Documentation</option>
    </select>

    <select name="spec">
      <option value="">Related specification</option>
      ${issueSpecOptions}
    </select>

    <textarea
      name="description"
      rows="3"
      placeholder="Describe the problem or requested change"
      required
    ></textarea>

    <button type="submit">Raise issue</button>
    <span id="issue-create-status"></span>
  </form>

  <div id="issues-list" class="issues-list">
    Loading GitHub issues…
  </div>
</section>

<section class="issues-panel" id="llm-tasks-panel">
  <div class="issues-heading">
    <div><h2>@llm Tasks</h2><div id="llm-task-counts" class="context">Loading…</div></div>
    <button type="button" onclick="loadLlmTasks()">Refresh @llm</button>
  </div>
  <p class="context">Only <code>@llm</code> creates an LLM task. GitHub issues or milestones are created only after a human clicks Approve.</p>
  <div id="llm-task-list"><p class="empty">Loading @llm tasks…</p></div>
</section>
<div class="sync-tools" aria-label="GitHub sync" role="group">
  <!-- board-source-sync -->
  <!-- board-wiki-sync -->
</div>
<p class="footer-note">Specifications are generated from the selected code path and published to HedgeDoc.</p></main>
<script>
function formatDuration (seconds) {
  seconds = Math.max(0, Number(seconds) || 0)
  const minutes = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60)
    const mins = minutes % 60
    return hours + 'h ' + mins + 'm'
  }
  if (minutes) return minutes + 'm ' + secs + 's'
  return secs + 's'
}

async function pollRefresh () {
  const button = document.getElementById('refresh-button')
  const stopButton = document.getElementById('refresh-stop-button')
  const status = document.getElementById('refresh-status')
  const detail = document.getElementById('refresh-detail')
  const progress = document.getElementById('refresh-progress')

  try {
    const response = await fetch('/refresh-status', { cache: 'no-store' })
    const data = await response.json()
    progress.value = data.progress || 0

    if (data.status === 'running') {
      button.disabled = true
      if (stopButton) {
        stopButton.hidden = false
        stopButton.disabled = false
      }
      status.textContent = data.phase + ' · ' + (data.progress || 0) + '%'
      let text = 'Elapsed ' + formatDuration(data.elapsedSeconds)
      if (data.etaSeconds != null) text += ' · ETA ~' + formatDuration(data.etaSeconds)
      else if (data.overEstimate) text += ' · longer than estimate'
      if (data.pid) text += ' · PID ' + data.pid
      detail.textContent = text
      return
    }

    button.disabled = false
    if (stopButton) {
      stopButton.hidden = false
      stopButton.disabled = true
    }

    if (data.status === 'complete') {
      progress.value = 100
      status.textContent = 'Complete'
      detail.textContent = 'Finished in ' + formatDuration(data.elapsedSeconds)
      return
    }

    if (data.status === 'failed') {
      status.textContent = 'Failed'
      detail.textContent = 'Exit ' + data.exitCode + ' · after ' + formatDuration(data.elapsedSeconds)
      return
    }

    if (data.status === 'stopped') {
      progress.value = data.progress || 0
      status.textContent = 'Stopped'
      detail.textContent = 'Stopped after ' + formatDuration(data.elapsedSeconds)
      return
    }

    progress.value = 0
    status.textContent = 'Idle'
    detail.textContent = ''
  } catch {
    status.textContent = 'Status unavailable'
    if (stopButton) {
      stopButton.hidden = false
      stopButton.disabled = true
    }
  }
}

async function stopRefresh () {
  const stopButton = document.getElementById('refresh-stop-button')
  const status = document.getElementById('refresh-status')
  const detail = document.getElementById('refresh-detail')

  if (stopButton) stopButton.disabled = true
  status.textContent = 'Stopping…'

  try {
    const response = await fetch('/refresh-stop', { method: 'POST' })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || 'Unable to stop refresh')
    detail.textContent = data.pid ? 'Stopping PID ' + data.pid : ''
    setTimeout(pollRefresh, 500)
  } catch (error) {
    status.textContent = 'Stop failed'
    detail.textContent = error.message || String(error)
    if (stopButton) stopButton.disabled = false
  }
}

async function refreshSpecs (event, form) {
  event.preventDefault()
  const button = document.getElementById('refresh-button')
  const input = document.getElementById('refresh-path')
  const status = document.getElementById('refresh-status')
  button.disabled = true
  status.textContent = 'Starting…'

  try {
    const body = new URLSearchParams()
    body.set('path', input.value.trim())
    const response = await fetch('/refresh-specdoc', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body
    })
    const data = await response.json()
    if (!response.ok) {
      status.textContent = data.error || 'Unable to start'
      button.disabled = false
      return
    }
    await pollRefresh()
  } catch {
    status.textContent = 'Failed to start'
    button.disabled = false
  }
}

pollRefresh()
setInterval(pollRefresh, 2000)
</script>
<script>
const ISSUE_NAMESPACE = ${JSON.stringify(String(params.get('ns') || ''))}

function escapeIssueHtml(value) {
  return String(value == null ? '' : value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function reviewTypeLabel(type) {
  return ({
    comment: 'Comment',
    ins: 'Insertion',
    del: 'Deletion',
    sub: 'Substitution'
  })[type] || type
}

function renderReviewSpan(span, index) {
  const line = span.line ? 'line ' + span.line : ''
  const head = '<div class="review-item-head"><strong>' +
    escapeIssueHtml(reviewTypeLabel(span.type)) + '</strong>' +
    (line ? '<span>' + escapeIssueHtml(line) + '</span>' : '') +
    (span.resolved ? '<span>resolved</span>' : '') +
    '</div>'

  if (span.type === 'comment') {
    const messages = (span.messages || []).map(message =>
      '<div class="review-message">' +
        (message.author ? '<span class="review-author">@' + escapeIssueHtml(message.author) + ':</span> ' : '') +
        escapeIssueHtml(message.text || '') +
      '</div>'
    ).join('')

    return '<div class="review-item' + (span.resolved ? ' review-resolved' : '') + '" data-review-index="' + index + '">' +
      head + messages +
      '<div class="review-actions">' +
        '<button type="button" data-review-action="reply" data-review-index="' + index + '">Reply</button>' +
        (!span.resolved && (span.messages || []).some(message => String(message.text || '').toLowerCase().includes('@llm'))
          ? '<button type="button" data-llm-run="1" data-review-index="' + index + '">Run LLM</button>'
          : '') +
        (!span.resolved ? '<button type="button" data-review-action="resolve" data-review-index="' + index + '">Resolve</button>' : '') +
      '</div></div>'
  }

  let body = ''
  if (span.type === 'sub') {
    body = '<pre>− ' + escapeIssueHtml(span.oldText || '') + '\\n+ ' + escapeIssueHtml(span.newText || '') + '</pre>'
  } else {
    body = '<pre>' + escapeIssueHtml(span.content || '') + '</pre>'
  }

  return '<div class="review-item review-suggestion" data-review-index="' + index + '">' +
    head + body +
    '<div class="review-actions">' +
      '<button type="button" data-review-action="accept" data-review-index="' + index + '">Accept</button>' +
      '<button type="button" data-review-action="reject" data-review-index="' + index + '">Reject</button>' +
    '</div></div>'
}

async function loadReviewPanel (panel, force = false) {
  const list = panel.querySelector('.review-comment-list')
  if (!list) return
  if (!force && list.dataset.reviewLoaded === '1') return

  list.textContent = 'Loading review…'
  const id = panel.dataset.reviewId

  try {
    const response = await fetch('/api/review?id=' + encodeURIComponent(id), { cache: 'no-store' })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || 'Unable to load review')

    panel._reviewData = data
    list.dataset.reviewLoaded = '1'

    const review = data.review || []
    const openComments = review.filter(span => span.type === 'comment' && !span.resolved).length
    const suggestions = review.filter(span => span.type !== 'comment').length
    const labels = []
    if (openComments) labels.push(openComments + ' open comment' + (openComments === 1 ? '' : 's'))
    if (suggestions) labels.push(suggestions + ' suggestion' + (suggestions === 1 ? '' : 's'))
    if (!labels.length) labels.push('clear')
    panel.querySelector('summary').textContent = 'Review · ' + labels.join(' · ')

    list.innerHTML = review.length
      ? review.map(renderReviewSpan).join('')
      : '<div class="review-message">No active CriticMarkup review items.</div>'
  } catch (error) {
    list.dataset.reviewLoaded = '0'
    list.innerHTML = '<div class="review-error">' + escapeIssueHtml(error.message) + '</div>'
  }
}

async function runReviewAction (panel, button) {
  const data = panel._reviewData
  const index = Number(button.dataset.reviewIndex)
  const span = data && data.review && data.review[index]
  if (!span) return

  const action = button.dataset.reviewAction
  let text = ''

  if (action === 'reply') {
    text = window.prompt('Reply to this review thread:', '') || ''
    if (!text.trim()) return
  }

  button.disabled = true
  try {
    const response = await fetch('/api/review', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: panel.dataset.reviewId,
        action,
        raw: span.raw,
        ordinal: span.ordinal,
        text
      })
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Review action failed')
    await loadReviewPanel(panel, true)
  } catch (error) {
    window.alert(error.message)
  } finally {
    button.disabled = false
  }
}

async function runLlmAction (button) {
  const panel = button.closest('.review-comments[data-review-id]')
  if (!panel) return

  button.disabled = true
  const oldText = button.textContent
  button.textContent = 'Starting…'

  try {
    const response = await fetch('/api/llm-run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: panel.dataset.reviewId })
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Unable to start Hermes')
    button.textContent = 'LLM started'
    window.setTimeout(() => {
      button.textContent = oldText
      button.disabled = false
    }, 2500)
  } catch (error) {
    button.textContent = oldText
    button.disabled = false
    window.alert(error.message)
  }
}

document.addEventListener('click', event => {
  const button = event.target.closest('button[data-llm-run]')
  if (!button) return
  event.preventDefault()
  event.stopPropagation()
  runLlmAction(button)
})

for (const panel of document.querySelectorAll('.review-comments[data-review-id]')) {
  panel.addEventListener('toggle', () => {
    if (panel.open) loadReviewPanel(panel)
  })
  panel.addEventListener('click', event => {
    const button = event.target.closest('button[data-review-action]')
    if (button) runReviewAction(panel, button)
  })
}

async function validateGithubConnection() {
  const button = document.getElementById('github-validate-button')
  const status = document.getElementById('github-connection-status')

  if (!button || !status) return
  if (!ISSUE_NAMESPACE) {
    status.textContent = 'Select a project first'
    return
  }

  button.disabled = true
  status.textContent = 'Validating ' + ISSUE_NAMESPACE + '…'

  try {
    const query = new URLSearchParams({ ns: ISSUE_NAMESPACE })
    const response = await fetch('/api/github-validate?' + query.toString(), { cache: 'no-store' })
    const text = await response.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch {}

    if (!response.ok) {
      throw new Error(data && data.error ? data.error : (text || 'GitHub validation failed'))
    }

    const parts = [
      'Connected',
      data.repo,
      data.login ? 'as ' + data.login : null,
      data.issuesEnabled ? 'issues enabled' : 'issues DISABLED',
      Number.isFinite(Number(data.openIssues)) ? String(data.openIssues) + ' open' : null
    ].filter(Boolean)
    status.textContent = parts.join(' · ')
  } catch (error) {
    status.textContent = 'GitHub validation failed: ' + error.message
  } finally {
    button.disabled = false
  }
}

async function loadIssues() {
  const list = document.getElementById('issues-list')
  const counts = document.getElementById('issue-counts')

  if (!list || !counts) return

  try {
    const query = new URLSearchParams({ state: 'open' })
    if (ISSUE_NAMESPACE) query.set('ns', ISSUE_NAMESPACE)
    const response = await fetch('/api/issues?' + query.toString(), {
      cache: 'no-store'
    })

    const data = await response.json()

    if (!response.ok) {
      throw new Error(data.error || 'Unable to load issues')
    }

    const issues = data.issues || []
    const open = issues.filter(issue =>
      String(issue.state).toUpperCase() === 'OPEN'
    ).length
    counts.textContent = open + ' open'

    if (!issues.length) {
      list.innerHTML = '<p class="empty">No GitHub issues.</p>'
      return
    }

    list.innerHTML = issues.map(issue => {
      const state = String(issue.state || '').toLowerCase()

      return '<div class="issue-row">' +
        '<span class="issue-state ' + escapeIssueHtml(state) + '">' +
          escapeIssueHtml(state) +
        '</span>' +
        '<span class="issue-number">#' +
          escapeIssueHtml(issue.number) +
        '</span>' +
        '<a href="' +
          escapeIssueHtml(issue.url) +
          '" target="_blank" rel="noopener">' +
          escapeIssueHtml(issue.title) +
        '</a>' +
      '</div>'
    }).join('')
  } catch (error) {
    counts.textContent = 'Unavailable'
    list.textContent = error.message
  }
}

async function createIssue(event, form) {
  event.preventDefault()

  const status = document.getElementById('issue-create-status')
  const button = form.querySelector('button[type="submit"]')

  button.disabled = true
  status.textContent = 'Creating…'

  try {
    const body = new URLSearchParams(new FormData(form))
    if (ISSUE_NAMESPACE) body.set('namespace', ISSUE_NAMESPACE)

    const response = await fetch('/api/issues', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded'
      },
      body
    })

    const contentType = response.headers.get('content-type') || ''
    const data = contentType.includes('application/json')
      ? await response.json()
      : { error: (await response.text()).trim() || 'Unable to create issue' }

    if (!response.ok) {
      throw new Error(data.error || 'Unable to create issue')
    }

    status.innerHTML =
      'Created <a target="_blank" rel="noopener" href="' +
      escapeIssueHtml(data.url) +
      '">GitHub issue</a>'

    form.querySelector('[name="title"]').value = ''
    form.querySelector('[name="description"]').value = ''

    await loadIssues()
  } catch (error) {
    status.textContent = error.message
  } finally {
    button.disabled = false
  }
}

loadIssues()
</script>


<script>
const LLM_NAMESPACE = ${JSON.stringify(String(params.get('ns') || ''))}
function llmEsc(value) {
  return String(value == null ? '' : value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}
function llmTaskCard(task) {
  const meta = '<div class="llm-task-head"><strong>' + llmEsc(task.specTitle) + '</strong><span class="llm-task-status">' + llmEsc(task.status) + '</span><span class="context">' + llmEsc(task.repo) + '</span>' + (task.line ? '<span class="context">line ' + llmEsc(task.line) + '</span>' : '') + '</div>'
  if (task.status === 'approved') {
    return '<article class="llm-task-card llm-task-approved" data-llm-task="' + llmEsc(task.id) + '">' + meta + '<div class="llm-task-instruction">' + llmEsc(task.instruction) + '</div><div><strong>Human approved · ready for LLM</strong>' + (task.githubUrl ? ' · <a target="_blank" rel="noopener" href="' + llmEsc(task.githubUrl) + '">GitHub</a>' : '') + '</div></article>'
  }
  const selected = (value) => task.action === value ? ' selected' : ''
  return '<article class="llm-task-card" data-llm-task="' + llmEsc(task.id) + '">' + meta + '<div class="llm-task-instruction">' + llmEsc(task.instruction) + '</div><div class="llm-task-form"><select name="action"><option value="bug"' + selected('bug') + '>Bug</option><option value="feature"' + selected('feature') + '>Feature</option><option value="milestone"' + selected('milestone') + '>Milestone</option></select><input name="title" value="' + llmEsc(task.title) + '" aria-label="GitHub title"><textarea name="description" aria-label="GitHub description">' + llmEsc(task.instruction) + '</textarea><div class="llm-task-actions"><button type="button" onclick="approveLlmTask(this)">Approve & create GitHub</button><button type="button" onclick="dismissLlmTask(this)">Dismiss</button><span class="context" data-llm-status></span></div></div></article>'
}
async function loadLlmTasks() {
  const list = document.getElementById('llm-task-list'); const counts = document.getElementById('llm-task-counts'); if (!list || !counts) return
  try {
    const query = new URLSearchParams(); if (LLM_NAMESPACE) query.set('ns', LLM_NAMESPACE)
    const response = await fetch('/api/llm/tasks?' + query.toString(), { cache: 'no-store' }); const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Unable to load @llm tasks')
    const tasks = data.tasks || []; const pending = tasks.filter(task => task.status !== 'approved').length; const approved = tasks.filter(task => task.status === 'approved').length
    counts.textContent = pending + ' awaiting approval · ' + approved + ' ready for LLM'; list.className = 'llm-task-list'; list.innerHTML = tasks.length ? tasks.map(llmTaskCard).join('') : '<p class="empty">No open @llm tasks.</p>'
  } catch (error) { counts.textContent = 'Unavailable'; list.innerHTML = '<p class="empty">' + llmEsc(error.message) + '</p>' }
}
async function approveLlmTask(button) {
  const card = button.closest('[data-llm-task]'); const status = card.querySelector('[data-llm-status]'); const id = card.dataset.llmTask; button.disabled = true; status.textContent = 'Creating…'
  try {
    const payload = { action: card.querySelector('[name="action"]').value, title: card.querySelector('[name="title"]').value, description: card.querySelector('[name="description"]').value }
    const response = await fetch('/api/llm/tasks/' + encodeURIComponent(id) + '/approve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }); const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Approval failed'); await loadLlmTasks(); if (typeof loadIssues === 'function') await loadIssues()
  } catch (error) { status.textContent = error.message; button.disabled = false }
}
async function dismissLlmTask(button) {
  const card = button.closest('[data-llm-task]'); const status = card.querySelector('[data-llm-status]'); const id = card.dataset.llmTask; button.disabled = true; status.textContent = 'Dismissing…'
  try { const response = await fetch('/api/llm/tasks/' + encodeURIComponent(id) + '/dismiss', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Dismiss failed'); await loadLlmTasks() } catch (error) { status.textContent = error.message; button.disabled = false }
}
loadLlmTasks()
</script>

</body></html>`
}


function taskPage (tasks, params, sourceAt) {
  const q = String(params.get('q') || '')
  const statusFilter = String(params.get('status') || '')
  const selectedNamespace = String(params.get('ns') || '').trim()
  const visible = filterMarkdownTasks(tasks, params)
  const namespaces = [...new Set(tasks.map(task => task.namespace).filter(Boolean))].sort()
  const taskStatuses = [['open', 'Open'], ['done', 'Done']]
  const buckets = new Map(taskStatuses.map(([key]) => [key, []]))

  for (const task of visible) (buckets.get(task.status) || buckets.get('open')).push(task)
  for (const bucket of buckets.values()) {
    bucket.sort((a, b) => String(b.changed || '').localeCompare(String(a.changed || '')) || Number(a.line || 0) - Number(b.line || 0))
  }

  const taskCard = task => `<article class="card task-card"
    data-note-id="${esc(task.noteId)}"
    data-line="${esc(task.line)}"
    data-raw="${esc(task.raw)}"
    data-done="${task.done ? 'true' : 'false'}">
    <h3><a href="${esc(task.noteUrl)}" target="_blank" rel="noreferrer">${esc(task.text)}</a></h3>
    <div class="card-meta">
      <span class="ns">${esc(task.namespace || '')}</span>
      <span>${esc(task.noteTitle || task.noteId)}</span>
      <span>line ${esc(task.line)}</span>
      ${task.changed ? `<time datetime="${esc(task.changed)}" title="${esc(task.changed)}">${esc(relativeTime(task.changed))}</time>` : ''}
    </div>
    <div class="task-actions">
      <button type="button" onclick="toggleMarkdownTask(this)">${task.done ? 'Reopen' : 'Complete'}</button>
      <span class="task-action-status" aria-live="polite"></span>
    </div>
  </article>`

  const cols = taskStatuses.map(([key, label]) => {
    const cards = buckets.get(key).map(taskCard).join('')
    return `<section class="col" data-status="${esc(key)}">
      <h2><span class="status-dot" aria-hidden="true"></span>${esc(label)} <span class="count">${buckets.get(key).length}</span></h2>
      ${cards || '<p class="empty">No tasks in this state.</p>'}
    </section>`
  }).join('')

  const options = namespaces.map(ns => {
    const task = tasks.find(item => item.namespace === ns)
    return `<option value="${esc(ns)}"${selectedNamespace === ns ? ' selected' : ''}>${esc(task?.projectName || ns)}</option>`
  }).join('')

  const statusOptions = taskStatuses
    .map(([key, label]) => `<option value="${esc(key)}"${statusFilter === key ? ' selected' : ''}>${esc(label)}</option>`)
    .join('')

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tasks</title><link rel="stylesheet" href="/assets/ui.css"><link rel="stylesheet" href="/assets/board.css">
<style>
.readonly-badge{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;background:var(--success-soft);color:var(--success);font-size:12px}
.board{align-items:stretch}.col{max-width:420px}.empty{color:var(--muted);font-size:13px}.toolbar select{min-width:160px}
.task-actions{display:flex;gap:8px;align-items:center;margin-top:10px}.task-action-status{font-size:12px;color:var(--muted)}
${TASK_CHAT_CSS}
</style></head><body class="board-page">
${sharedNavbar('tasks')}
<main><div class="page-heading"><div><h1>Tasks</h1><p class="context">Markdown checkboxes stored in HedgeDoc notes</p></div></div>
${TASK_CHAT_HTML}
<form class="toolbar" method="get" action="/">
<input type="hidden" name="mode" value="tasks">
<input type="hidden" name="list" value="${esc(params.get('list') || '')}">
<div class="search"><input type="search" name="q" value="${esc(q)}" placeholder="Filter these tasks" aria-label="Filter these tasks"></div>
<label>Namespace <select name="ns"><option value="">All namespaces</option>${options}</select></label>
<label>Status <select name="status"><option value="">All states</option>${statusOptions}</select></label>
<button type="submit">Apply</button><a class="button" href="/?mode=tasks">Clear</a>
</form>
<div class="board-summary"><span>${visible.length} ${visible.length === 1 ? 'task' : 'tasks'}</span><span>Adapter snapshot: ${esc(sourceAt || 'unknown')}</span></div>
<div class="board">${cols}</div>
</main>
<script>
async function toggleMarkdownTask (button) {
  const card = button.closest('[data-note-id]')
  const status = card.querySelector('.task-action-status')
  const payload = {
    noteId: card.dataset.noteId,
    line: Number(card.dataset.line),
    raw: card.dataset.raw,
    done: card.dataset.done !== 'true'
  }
  button.disabled = true
  status.textContent = payload.done ? 'Completing…' : 'Reopening…'
  try {
    const response = await fetch('/api/tasks/toggle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || 'Task update failed')
    window.location.reload()
  } catch (error) {
    status.textContent = error.message
    button.disabled = false
  }
}
${TASK_CHAT_JS}
</script>
</body></html>`
}

function specdocEnginePanel(res,status,type,body){
  if(status!==200||!String(type).includes('text/html')||!res.req)return body
  const u=new URL(res.req.url,'http://localhost')
  if(!(/^benchmarks?$/i.test(u.searchParams.get('mode')||'')||/^\/benchmarks?\/?$/i.test(u.pathname)))return body
  const box=`<section id="specdoc-engine-card" style="margin:12px;padding:12px;background:#eef5ff;color:#142a40;border:1px solid #bdcee1;border-radius:6px;font:14px system-ui">
  <strong>192.168.1.169 · Automatic engine</strong> · Gemma 4 12B QAT Q4_0 · 25,600 context
  <button type="button" id="sd-engine-refresh">Check engine</button>
  <div role="status" id="sd-engine-result">Checking…</div>
  <small>After a powered-off card swap, the next launch selects Kepler for K80 or Maxwell for M60. This profile applies to .169 only.</small>
  </section><script>(()=>{const b=document.getElementById('sd-engine-refresh'),r=document.getElementById('sd-engine-result')
  async function check(){b.disabled=true
  try{const response=await fetch('/api/specdoc-engine',{cache:'no-store'})
  if(!response.ok)throw Error()
  const x=await response.json()
  r.textContent=x.gpu+' → '+x.engine+' · '+x.state}
  catch{r.textContent='Cannot verify engine on .169. Check the gateway before benchmarking.'}
  finally{b.disabled=false}}
  b.onclick=check;check()})()</script>`
  if(String(body).includes('<div class="bar"><div><h1>Benchmarks</h1>'))return String(body).replace(/<div class="bar"><div><h1>Benchmarks<\/h1>[\s\S]*?<\/a><\/div>/,heading=>heading+box)
  if(String(body).includes('<main>'))return String(body).replace('<main>',()=>'<main>'+box)
  if(!/<body\b/i.test(String(body)))return box+String(body)
  return String(body).replace(/<body\b[^>]*>/i,tag=>tag+box)
}

function specdocMeterPanel(res,status,type,body){
  if(status!==200||!String(type).includes('text/html')||!res.req)return body
  const u=new URL(res.req.url,'http://localhost')
  if(!(/^benchmarks?$/i.test(u.searchParams.get('mode')||'')||/^\/benchmarks?\/?$/i.test(u.pathname)))return body
  const code=require('node:fs').readFileSync(require('node:path').join(__dirname,'specdoc-hardware.js'),'utf8')
  const block='<script data-sd-hardware>'+code+'</script>'
  const html=String(body)
  return /<\/body>/i.test(html)?html.replace(/<\/body>/i,tag=>block+tag):html+block
}
function sharedNavbar (active) {
  const pages = [
    ['specs','Specifications'], ['tasks','Tasks'], ['inventory','Inventory'],
    ['builds','Builds'], ['benchmarks','Benchmarks'], ['marketplace','Marketplace']
  ]
  return require('./tiles').navigation(pages, active)
}

// Preserve each standalone page's forms, scripts and responsive layout.
function sharedBoardPage (html, mode) {
  const opening = {
    builds: /<\/head><body><nav>[^]*?<\/nav>/,
    inventory: /<\/head><body><header>[^]*?<\/header>/,
    benchmarks: /<header><nav>[^]*?<\/nav><\/header>/
  }[mode]
  if (!opening.test(html)) throw Error('Missing navigation for ' + mode)
  const styles = `<link rel="stylesheet" href="/assets/ui.css">
  <style>
    .readonly-badge{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;background:var(--success-soft);color:var(--success);font-size:12px}
    body.board-page{max-width:none;margin:0;padding:0;background:var(--canvas);color:var(--text)}
    .app-header .app-nav{max-width:none;margin:0;padding:0;border:0}
    .app-header .brand,main a{color:inherit}
    .app-header .app-nav a{text-decoration:none}
    .app-header button{width:auto;font-weight:400}
    .app-header .header-actions{flex-wrap:wrap;max-width:100%}
    main h1{margin:0;font-size:26px;line-height:1.2;font-weight:600;letter-spacing:-.5px}
    main h2,main label,main th,main legend{font-weight:600}
    main small,main .label,main form>p,main .bar p{color:var(--muted)}
    main :is(input:not([type=checkbox]):not([type=radio]),select,textarea,button){
      font:inherit;background:var(--surface);color:var(--text);padding:6px 11px;
      border:1px solid var(--border);border-radius:6px;min-height:36px;max-width:100%
    }
    main button:hover,main select:hover{background:var(--hover)}
    main button.primary,main #build button[type=submit]{color:var(--accent);background:var(--accent-soft);font-weight:600}
    main .stop,main .error{color:var(--danger)}
    main .warn{color:var(--warning)}
    main :is(.table,article,section,fieldset,form#build){background:var(--surface);border-color:var(--border);border-radius:8px}
    main :is(.table,table) td,main :is(.table,table) th,main .row,#gpuTable td,#gpuTable th{border-color:var(--border)}
    main .table td:last-child{background:var(--surface)}
    main th,main .table th:last-child,#gpuTable th,main .chip{background:var(--lane);color:var(--text)}
    main tr:nth-child(even),main .metric,main svg{background:var(--canvas)}
    #gpuTable tr:hover{background:var(--hover)}
    #gpuTable summary{color:var(--accent)}
    main .metrics{background:var(--border);border-color:var(--border)}
    main .complete,main .running{background:var(--success-soft);color:var(--success)}
    main svg{width:100%;height:45px}
    main .bar{margin-top:0}
    main #specdoc-engine-card{background:var(--surface)!important;color:var(--text)!important;border-color:var(--border)!important;margin:0 0 18px!important;font:inherit!important}
    @media(max-width:700px){.app-header .app-nav{padding-bottom:10px}main{padding:16px}}
  </style>`
  const start = styles + '</head><body class="board-page">' + sharedNavbar(mode)
  if (mode === 'builds') {
    return html.replace(opening, () => start + '<main>').replace('</body>', '</main></body>')
  }
  if (mode === 'benchmarks') {
    html = html.replace('<html lang="en"><meta', '<html lang="en"><head><meta').replace('</html>', '</body></html>')
  }
  return html.replace(opening, () => start)
}

function marketplaceIndex ({ builds }) {
  const rows = builds.filter(b => b.current !== false && b.id)
    .map(b => require('./tiles').machine(b, true, esc))
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Marketplace</title><link rel="stylesheet" href="/assets/ui.css"><link rel="stylesheet" href="/assets/board.css">
    <style>
      .readonly-badge{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;background:var(--success-soft);color:var(--success);font-size:12px}
    </style>
    </head><body class="board-page">${sharedNavbar('marketplace')}<main>
    <div class="page-heading"><div><h1>Marketplace</h1><p class="context">Choose a build to create or edit its advert.</p></div></div>
    ${rows.length ? '<ul class="machine-grid">' + rows.join('') + '</ul>' : '<p>No current builds. <a href="/?mode=builds">Go to Builds</a></p>'}
    </main></body></html>`
}

// Standalone editors and comparison pages use both full and abbreviated HTML.
function detailBoardPage (html, mode) {
  const inventory = mode === 'price' || mode === 'nvme'
  const parent = inventory ? 'inventory' : 'builds'
  const start = html.match(/^<!doctype html>\s*(?:<html[^>]*>\s*)?(?:<head>\s*)?([\s\S]*?<\/style>)\s*(?:<\/head>\s*)?(?:<body>\s*)?/i)
  if (!start) throw Error('Missing board page head')
  const content = html.slice(start[0].length).replace(/(?:<\/body>\s*)?(?:<\/html>)?\s*$/i, '')
  const main = content.startsWith('<main>') ? content : '<main>' + content + '</main>'
  return '<!doctype html><html lang="en"><head>' + start[1] +
    '<link rel="stylesheet" href="/assets/ui.css"></head><body class="board-page">' +
    sharedNavbar(parent) + '<div class="board-detail">' + main + '</div></body></html>'
}

function send (res, status, type, body, extra = {}) {
  if (status === 200 && typeof body === 'string' && type.startsWith('text/html') && res.req) {
    const url = new URL(res.req.url, 'http://localhost')
    const mode = url.searchParams.get('mode')
    if (url.pathname === '/' && !body.includes('<header class="app-header tile-header">') &&
        (['price','nvme','discover-build'].includes(mode) || (mode === 'builds' && url.searchParams.has('edit')))) {
      body = detailBoardPage(body, mode)
    }
  }
  if (status === 200 && typeof body === 'string' && type.startsWith('text/html') && body.includes('<header class="app-header tile-header">')) {
    body = body.replace(/<title>(?:SpecDoc )?([^<]+?)(?: · SpecDoc)?<\/title>/, '<title>$1</title>')
      .replace('</head>', () => {
        const active = body.match(/class="tile-([a-z]+)" aria-current="page"/)?.[1]
        return require('./tiles').favicon(active) + '<link rel="stylesheet" href="/assets/tiles.css?v=3"></head>'
      })
      .replace('<body class="board-page">','<body class="board-page tile-page">')
  }
  body=specdocMeterPanel(res,status,type,body)
  body=specdocEnginePanel(res,status,type,body)
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body)
  res.writeHead(status, { 'content-type': type, 'content-length': buffer.length, ...extra })
  res.end(buffer)
}

function staticFile (res, pathname) {
  const allowed = new Map([
    ['/assets/tiles.css', path.join(__dirname, 'assets', 'tiles.css')],
    ['/assets/ui.css', path.join(__dirname, 'assets', 'ui.css')],
    ['/assets/board.css', path.join(__dirname, 'assets', 'board.css')]
  ])
  if (pathname.startsWith('/fonts/')) {
    const name = path.basename(pathname)
    if (!/^[A-Za-z0-9_.-]+$/.test(name)) return false
    const file = path.join(__dirname, 'assets', 'fonts', name)
    if (!fs.existsSync(file)) return false
    return send(res, 200, 'font/woff2', fs.readFileSync(file), { 'cache-control': 'public, max-age=86400' }), true
  }
  const file = allowed.get(pathname)
  if (!file || !fs.existsSync(file)) return false
  send(res, 200, 'text/css; charset=utf-8', fs.readFileSync(file), { 'cache-control': 'public, max-age=300' })
  return true
}

async function readRequestBody (req, maxBytes = 4096) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw new Error('request body too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}


async function readIssueBody (req, maxBytes = 16384) {
  const chunks = []
  let size = 0

  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw new Error('request body too large')
    chunks.push(chunk)
  }

  return Buffer.concat(chunks).toString('utf8')
}

const specdocTaskChatHandler = require('./task-chat').createHandler({
  SOURCE, PUBLIC_ONLY, HERMES_HOST, readRequestBody, send,
  invalidate: () => { markdownTaskCache.expires = 0; cache.expires = 0 }
})
const TASK_CHAT_HTML = fs.readFileSync(path.join(__dirname, 'task-chat-ui.html'), 'utf8')
const TASK_CHAT_CSS = fs.readFileSync(path.join(__dirname, 'task-chat-ui.css'), 'utf8')
const TASK_CHAT_JS = fs.readFileSync(path.join(__dirname, 'task-chat-ui.js'), 'utf8')

const server = http.createServer(async (req, res) => {
  try {
    if(req.method==='GET'&&req.url.startsWith('/api/specdoc-telemetry?')){
      const headers={'cache-control':'no-store'}
      if(!require('./inventory-board').authorized(req))return send(res,401,'text/plain','Login required',headers)
      const p=new URL(req.url,'http://localhost').searchParams
      const machine=p.get('machine')||'169'
      const endpoint=machine==='185'?'http://192.168.1.185:8080':machine==='169'?'http://192.168.1.169:8080':null
      if(!endpoint)return send(res,400,'text/plain','Unknown benchmark host',headers)
      const start=p.get('start'),ms=p.get('ms')
      if(!/^[0-9]{13}$/.test(start)||!/^\d{4,7}$/.test(ms)||+ms>3600000)return send(res,400,'text/plain','Invalid interval',headers)
      try{
        const result=await fetch(endpoint+'/specdoc-telemetry?start='+start+'&ms='+ms,{signal:AbortSignal.timeout(8000),redirect:'error'})
        if(!result.ok)throw Error()
        const data=await result.json()
        return send(res,200,'application/json',JSON.stringify({report:data.report||null}),headers)
      }catch{return send(res,502,'text/plain','Hardware report unavailable',headers)}
    }

    if(req.method==='GET'&&req.url==='/api/specdoc-engine'){
      const h={'cache-control':'no-store'}
      if(!require('./inventory-board').authorized(req))return send(res,401,'text/plain','Login required',h)
      try{
        const result=await fetch('http://192.168.1.169:8080/specdoc-engine',{signal:AbortSignal.timeout(9000),redirect:'error'})
        if(!result.ok)throw Error()
        const {gpu,engine,state}=await result.json()
        if(!['Tesla K80','Tesla M60','Unknown'].includes(gpu)||!['Kepler','Maxwell','Unavailable'].includes(engine)||!['Profile running','Other backend','Idle or stopped'].includes(state))throw Error()
        return send(res,200,'application/json',JSON.stringify({gpu,engine,state}),h)
      }catch{return send(res,502,'text/plain','Engine unavailable',h)}
    }

    const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`)
    if(url.pathname==='/'&&url.searchParams.get('mode')==='marketplace'){
      const headers={'cache-control':'no-store','referrer-policy':'no-referrer'}
      if(!require('./inventory-board').authorized(req))return send(res,401,'text/plain','Login required',{...headers,'www-authenticate':'Basic realm="SpecDoc Inventory"'})
      if(req.method!=='GET')return send(res,405,'text/plain','GET required',headers)
      try{
        if(!url.searchParams.get('id')){
          const data=await sourceJson('/api/builds',Math.max(FETCH_TIMEOUT_MS,60000))
          return send(res,200,'text/html; charset=utf-8',marketplaceIndex(data),headers)
        }
        const data=await sourceJson('/api/marketplace?id='+encodeURIComponent(url.searchParams.get('id')||''),60000)
        return send(res,200,'text/html; charset=utf-8',require('./builds-board').marketplace(data,sharedNavbar('marketplace')),headers)
      }catch(e){return send(res,503,'text/plain','Draft unavailable. Check the private build and retry in a minute.',headers)}
    }
    if((url.pathname==='/'&&url.searchParams.get('mode')==='benchmarks')||url.pathname==='/api/benchmarks'||url.pathname==='/api/pocketflow-lab'){
      const headers={'cache-control':'no-store','referrer-policy':'no-referrer'}
      if(!require('./inventory-board').authorized(req))return send(res,401,'text/plain','Login required',{...headers,'www-authenticate':'Basic realm="SpecDoc Inventory"'})
      const lab = require('./pocketflow-lab')
      if (url.pathname === '/api/pocketflow-lab') return lab.handle(req,res,readRequestBody)
      if (req.method === 'GET' && url.pathname === '/') {
        const page = sharedBoardPage(require('./builds-board').benchmarkPage(), 'benchmarks')
        const html = await require('./refresh-results')(page, path.join(ROOT, 'logs/refresh-benchmarks'), esc)
        return send(res, 200, 'text/html; charset=utf-8', lab.render(html), headers)
      }
      const reply=(status,data)=>send(res,status,'application/json',JSON.stringify(data),headers)
      if(url.pathname!=='/api/benchmarks'||req.method!=='POST'||!['http://'+req.headers.host,'https://'+req.headers.host].includes(req.headers.origin)||req.headers['content-type']!=='application/json')return reply(403,{error:'Forbidden'})
      try{
        const input=JSON.parse(await readRequestBody(req,2048))
        const data=await require('./builds-board').benchmarks.action(input,()=>require('./project-compare').builds(()=>sourceJson('/api/benchmark-builds',120000)),async payload=>{
          const r=await fetch(SOURCE+'/api/benchmark-builds',{method:'POST',headers:{'content-type':'application/json',cookie:req.headers.cookie||''},body:JSON.stringify(payload),signal:AbortSignal.timeout(90000)})
          const out=await r.json()
          if(!r.ok||!out.ok)throw Error(out.error||'Unable to save the report')
        })
        return reply(200,data)
      }catch(e){return reply(400,{error:e.message})}
    }
    if ((url.pathname==='/'&&url.searchParams.get('mode')==='builds')||url.pathname==='/api/builds/create'||url.pathname==='/api/builds/edit') {
      if(!require('./inventory-board').authorized(req))return send(res,401,'text/plain','Login required',{'www-authenticate':'Basic realm="SpecDoc Inventory"','cache-control':'no-store'})
      const headers={'cache-control':'no-store','referrer-policy':'no-referrer'}
      if(req.method==='GET'&&url.pathname==='/'&&url.searchParams.has('edit'))return send(res,200,'text/html; charset=utf-8',require('./builds-board').editPage(await sourceJson('/api/builds?edit='+encodeURIComponent(url.searchParams.get('edit')),120000)),headers)
      if(req.method==='GET'&&url.pathname==='/')return send(res,200,'text/html; charset=utf-8',sharedBoardPage(require('./builds-board').page(await sourceJson('/api/builds',Math.max(FETCH_TIMEOUT_MS,60000)),url.searchParams.getAll('part')), 'builds'),headers)
      if(req.method==='POST'&&['/api/builds/create','/api/builds/edit'].includes(url.pathname)){
        if(req.headers.origin!==`http://${req.headers.host}`&&req.headers.origin!==`https://${req.headers.host}`)return send(res,403,'application/json',JSON.stringify({error:'Origin mismatch'}),headers)
        if(!String(req.headers['content-type']).startsWith('application/json'))return send(res,415,'application/json',JSON.stringify({error:'JSON required'}),headers)
        let payload
        try { payload=require('./discovery').bindScan(await readRequestBody(req,32768),url.pathname) }
        catch(e){return send(res,400,'application/json',JSON.stringify({error:e.message}),headers)}
        const r=await fetch(SOURCE+url.pathname,{method:'POST',headers:{'content-type':'application/json',cookie:req.headers.cookie||''},body:payload,signal:AbortSignal.timeout(120000)})
        return send(res,r.status,'application/json',await r.text(),r.status===429?{...headers,'retry-after':r.headers.get('retry-after')||'300'}:headers)
      }
      return send(res,405,'text/plain','Method not allowed',headers)
    }
    if (url.pathname === '/' && url.searchParams.get('mode') === 'price') {
      if(!require('./inventory-board').authorized(req))return send(res,401,'text/plain','Login required',{'www-authenticate':'Basic realm="SpecDoc Inventory"','cache-control':'no-store'})
      return send(res,200,'text/html; charset=utf-8',require('./inventory-price-page').page(),{'cache-control':'no-store'})
    }
    if (url.pathname === '/api/inventory/hermes-control') {
      const headers={'cache-control':'no-store'}
      if(!require('./inventory-board').authorized(req))return send(res,401,'application/json',JSON.stringify({error:'Login required'}),headers)
      if(req.method!=='POST'||(req.headers.origin!==`http://${req.headers.host}`&&req.headers.origin!==`https://${req.headers.host}`)||!String(req.headers['content-type']).startsWith('application/json'))return send(res,403,'application/json',JSON.stringify({error:'Invalid request'}),headers)
      try {const input=JSON.parse(await readRequestBody(req,8192));return send(res,200,'application/json',JSON.stringify(await require('./inventory-hermes-control').control(input.action,HERMES_HOST)),headers)}catch(e){return send(res,502,'application/json',JSON.stringify({error:e.message}),headers)}
    }
    if ((url.pathname==='/'&&url.searchParams.get('mode')==='discover-build')||url.pathname.startsWith('/api/build-discovery/')) {
      const headers={'cache-control':'no-store','referrer-policy':'no-referrer'};
      if(!require('./inventory-board').authorized(req))return send(res,401,'text/plain','Login required',{'www-authenticate':'Basic realm="SpecDoc Inventory"',...headers});
      if(req.method==='GET'&&url.pathname==='/')return send(res,200,'text/html; charset=utf-8',require('fs').readFileSync(require('path').join(__dirname,'discovery.html'),'utf8'),headers);
      if(req.method!=='POST'||(req.headers.origin!==`http://${req.headers.host}`&&req.headers.origin!==`https://${req.headers.host}`)||!String(req.headers['content-type']).startsWith('application/json'))return send(res,403,'application/json',JSON.stringify({error:'Invalid request'}),headers);
      try {const input=JSON.parse(await readRequestBody(req,8192));const d=require('./discovery');const action=url.pathname.split('/').pop();const secure=!!req.socket.encrypted||(['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)&&/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host));let result;if(action==='start')result=d.start(input,secure,fresh=>sourceJson('/api/builds?discovery=1'+(fresh?'&verify=1':''),120000),HERMES_HOST);else if(action==='status')result=d.status(input.id);else if(action==='cancel')result=d.cancel(input.id);else if(action==='missing'||action==='create-missing')result=await d.missing({...input,action:action==='create-missing'?'create':'plan'},fresh=>sourceJson('/api/builds?discovery=1'+(fresh?'&verify=1':''),120000),HERMES_HOST);else throw Error('Unknown action');return send(res,200,'application/json',JSON.stringify(result),headers)}catch(e){return send(res,400,'application/json',JSON.stringify({error:e.message}),headers)}
    }
    if (url.pathname === '/api/builds/pricing') {
      const headers = {'cache-control':'no-store','referrer-policy':'no-referrer'}
      const reply = (status,body) => send(res,status,'application/json',JSON.stringify(body),headers)
      if (!require('./inventory-board').authorized(req)) return reply(401,{error:'Login required'})
      if (req.method !== 'POST') return reply(405,{error:'POST required'})
      if (![`http://${req.headers.host}`,`https://${req.headers.host}`].includes(req.headers.origin))
        return reply(403,{error:'Invalid origin'})
      if (String(req.headers['content-type']).split(';')[0].trim().toLowerCase() !== 'application/json')
        return reply(415,{error:'JSON required'})
      try {
        const input = JSON.parse(await readRequestBody(req,32768))
        return reply(200,require('./build-pricing').action(input,sourceJson,HERMES_HOST))
      } catch (e) {
        if ([400,404,409].includes(e.statusCode)) return reply(e.statusCode,{error:e.message})
        return reply(400,{error:'Invalid pricing request'})
      }
    }
    if (url.pathname === '/api/inventory/price') {
      const headers={'cache-control':'no-store'}
      if(!require('./inventory-board').authorized(req))return send(res,401,'application/json',JSON.stringify({error:'Login required'}),headers)
      if(req.method!=='POST'||(req.headers.origin!==`http://${req.headers.host}`&&req.headers.origin!==`https://${req.headers.host}`)||!String(req.headers['content-type']).startsWith('application/json'))return send(res,403,'application/json',JSON.stringify({error:'Invalid request'}),headers)
      try {
        const input=JSON.parse(await readRequestBody(req,8192))
        const {research}=require('./inventory-pricing')
        if(input?.action){
          try{
            const result=require('./price-jobs').action(input,HERMES_HOST,research)
            return send(res,input.action==='start'?202:200,'application/json',JSON.stringify(result),headers)
          }catch(e){return send(res,e.statusCode||400,'application/json',JSON.stringify({error:e.message}),headers)}
        }
        return send(res,200,'application/json',JSON.stringify(await research(input,HERMES_HOST)),headers)
      }catch(e){const status=e.statusCode===400||e instanceof SyntaxError?400:502;console.error('[inventory-price]',e.message);return send(res,status,'application/json',JSON.stringify({error:e.message}),headers)}
    }
    if (url.pathname === '/api/inventory/cost' || url.pathname === '/api/inventory/delete') {
      const headers={'cache-control':'no-store'}
      if(!require('./inventory-board').authorized(req))return send(res,401,'application/json',JSON.stringify({error:'Login required'}),headers)
      if(req.method!=='POST'||(req.headers.origin!==`http://${req.headers.host}`&&req.headers.origin!==`https://${req.headers.host}`)||!String(req.headers['content-type']).startsWith('application/json'))return send(res,403,'application/json',JSON.stringify({error:'Invalid request'}),headers)
      try {const r=await fetch(SOURCE+url.pathname,{method:'POST',headers:{'content-type':'application/json',cookie:req.headers.cookie||''},body:await readRequestBody(req,32768),signal:AbortSignal.timeout(60000)});return send(res,r.status,'application/json',await r.text(),r.status===429?{...headers,'retry-after':r.headers.get('retry-after')||'300'}:headers)}catch(e){return send(res,502,'application/json',JSON.stringify({error:e.message}),headers)}
    }
    if ((url.pathname==='/'&&url.searchParams.get('mode')==='nvme')||url.pathname==='/api/inventory/nvme'){
      const inv=require('./inventory-board'),headers={'cache-control':'no-store','referrer-policy':'no-referrer'}
      if(!inv.authorized(req))return send(res,401,'text/plain','Inventory login required',{...headers,'www-authenticate':'Basic realm="SpecDoc Inventory"'})
      const reply=(status,value)=>send(res,status,'application/json',JSON.stringify(value),headers)
      try{
        if(url.pathname==='/'&&req.method==='GET'){
          const data=await sourceJson('/api/nvme-comparison',120000)
          return send(res,200,'text/html; charset=utf-8',inv.comparePage(data,url.searchParams.get('target')),headers)
        }
        if(url.pathname!=='/api/inventory/nvme'||req.method!=='POST'||!['https://'+req.headers.host,'http://'+req.headers.host].includes(req.headers.origin)||!String(req.headers['content-type']).startsWith('application/json'))return reply(403,{error:'Forbidden'})
        const payload=JSON.parse(await readRequestBody(req,1024))
        if(payload.action==='saveSmart')return reply(200,await inv.saveSmart(payload,async record=>{
          const r=await fetch(SOURCE+'/api/nvme-save',{method:'POST',headers:{'content-type':'application/json',cookie:req.headers.cookie||''},body:JSON.stringify(record),signal:AbortSignal.timeout(90000)})
          const result=await r.json()
          if(!r.ok)throw Error(result.error||'Check HedgeDoc for the save result.')
          return result
        }))
        if(payload.action==='smart')return reply(200,await inv.smartJob(payload,require('./discovery').readNVMe))
        return reply(200,inv.compareJob(payload,HERMES_HOST,require('./discovery').nvmeResearch))
      }catch(error){return reply(error.statusCode===429?429:400,{error:error.message})}
    }
    if (url.pathname === '/' && url.searchParams.get('mode') === 'inventory') {
      const inventory = require('./inventory-board')
      if (req.method !== 'GET') return send(res, 405, 'text/plain', 'Method not allowed')
      if (!inventory.authorized(req)) return send(res, 401, 'text/plain', 'Inventory login required', {'www-authenticate':'Basic realm="SpecDoc Inventory"','cache-control':'no-store'})
      const data = await sourceJson('/api/inventory', Math.max(FETCH_TIMEOUT_MS, 60000))
      return send(res, 200, 'text/html; charset=utf-8', sharedBoardPage(inventory.page(data,url.searchParams), 'inventory'), {'cache-control':'no-store','referrer-policy':'no-referrer'})
    }
    if (await specdocTaskChatHandler(req, res, url)) return

    if (req.method === 'GET' && url.pathname === '/refresh-status') {
      return send(
        res,
        200,
        'application/json; charset=utf-8',
        JSON.stringify(refreshStatus()),
        { 'cache-control': 'no-store' }
      )
    }

    if (req.method === 'POST' && url.pathname === '/refresh-stop') {
      const pid = detectRefreshPid()
      if (!pid) {
        return send(
          res,
          409,
          'application/json; charset=utf-8',
          JSON.stringify({ ok: false, error: 'No Refresh specs job is running' })
        )
      }

      let pgid = 0
      try {
        pgid = Number(execFileSync('/usr/bin/ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim()) || 0
      } catch {}

      if (!pgid || pgid !== pid || pid === process.pid) {
        return send(
          res,
          409,
          'application/json; charset=utf-8',
          JSON.stringify({ ok: false, error: 'Refresh process-group safety check failed', pid, pgid })
        )
      }

      const before = refreshStatus()
      const oldState = readRefreshState()

      try {
        process.kill(-pid, 'SIGTERM')
      } catch (error) {
        return send(
          res,
          500,
          'application/json; charset=utf-8',
          JSON.stringify({ ok: false, error: error.message, pid })
        )
      }

      refreshPid = null
      const ended = Math.floor(Date.now() / 1000)
      const started = oldState?.started || Math.max(0, ended - Number(before.elapsedSeconds || 0))
      const source = String(oldState?.source || before.source || '').replace(/[\t\r\n]/g, ' ')
      const progress = Math.max(0, Math.min(100, Number(before.progress || oldState?.baseProgress || 0)))
      try {
        fs.mkdirSync(path.dirname(REFRESH_STATE), { recursive: true })
        fs.writeFileSync(
          REFRESH_STATE,
          ['stopped', pid, started, 'Stopped by user', progress, source, ended, 143].join('\t') + '\n'
        )
      } catch {}
      cache.expires = 0

      return send(
        res,
        200,
        'application/json; charset=utf-8',
        JSON.stringify({ ok: true, stopped: true, pid, progress })
      )
    }

    if (req.method === 'POST' && url.pathname === '/refresh-specdoc') {
      if (refreshRunning()) {
        return send(
          res,
          409,
          'application/json; charset=utf-8',
          JSON.stringify({ ok: false, error: 'Refresh already running', pid: detectRefreshPid() })
        )
      }

      const body = await readRequestBody(req)
      const form = new URLSearchParams(body)
      const requested = String(form.get('path') || ROOT).trim()
      const sourcePath = path.resolve(requested)
      const projectsRoot = path.resolve('/data/projects')

      if (sourcePath !== projectsRoot && !sourcePath.startsWith(projectsRoot + path.sep)) {
        return send(
          res,
          400,
          'application/json; charset=utf-8',
          JSON.stringify({ ok: false, error: 'Path must be under /data/projects' })
        )
      }

      if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isDirectory()) {
        return send(
          res,
          400,
          'application/json; charset=utf-8',
          JSON.stringify({ ok: false, error: 'Directory does not exist' })
        )
      }

      if (!fs.existsSync(REFRESH_SCRIPT)) {
        return send(
          res,
          500,
          'application/json; charset=utf-8',
          JSON.stringify({ ok: false, error: 'refresh-specdoc-board.sh not found' })
        )
      }

      fs.mkdirSync(path.dirname(REFRESH_LOG), { recursive: true })
      const log = fs.openSync(REFRESH_LOG, 'w')
      const child = spawn(REFRESH_SCRIPT, [sourcePath], {
        cwd: ROOT,
        detached: true,
        stdio: ['ignore', log, log],
        env: { ...process.env, SPECDOC_NO_RESTART: '1' }
      })
      fs.closeSync(log)

      refreshPid = child.pid
      child.unref()
      cache.expires = 0

      return send(
        res,
        202,
        'application/json; charset=utf-8',
        JSON.stringify({ ok: true, pid: refreshPid, path: sourcePath, log: REFRESH_LOG })
      )
    }

    if (req.method === 'GET' && url.pathname === '/api/review') {
      const id = String(url.searchParams.get('id') || '').trim()
      if (!id) {
        return send(res, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'id is required' }))
      }

      try {
        const spec = await loadCriticSpec(id)
        return send(
          res,
          200,
          'application/json; charset=utf-8',
          JSON.stringify(criticReviewPayload(spec)),
          { 'cache-control': 'no-store' }
        )
      } catch (e) {
        return send(
          res,
          e.statusCode || 502,
          'application/json; charset=utf-8',
          JSON.stringify({ error: e.message })
        )
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/llm-run') {
      try {
        const raw = await readRequestBody(req, 8192)
        const input = JSON.parse(raw || '{}')
        const id = String(input.id || '').trim()

        if (!id) {
          return send(res, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'id is required' }))
        }
        if (!/^[A-Za-z0-9._/-]+$/.test(id)) {
          return send(res, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'invalid spec id' }))
        }

        if (hermesRunPid) {
          try {
            process.kill(hermesRunPid, 0)
            return send(
              res,
              409,
              'application/json; charset=utf-8',
              JSON.stringify({ error: 'Hermes is already running', pid: hermesRunPid })
            )
          } catch (_) {
            hermesRunPid = null
          }
        }

        fs.mkdirSync(path.dirname(HERMES_LOG), { recursive: true })
        const log = fs.openSync(HERMES_LOG, 'a')
        const remoteCommand = `cd ${HERMES_DIR} && SPEC=${id} bash chat.sh`
        const child = spawn(
          'ssh',
          ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', HERMES_HOST, remoteCommand],
          {
            detached: true,
            stdio: ['ignore', log, log]
          }
        )
        fs.closeSync(log)

        hermesRunPid = child.pid
        child.once('exit', () => {
          if (hermesRunPid === child.pid) hermesRunPid = null
        })
        child.unref()

        return send(
          res,
          202,
          'application/json; charset=utf-8',
          JSON.stringify({ ok: true, pid: child.pid, spec: id, log: HERMES_LOG }),
          { 'cache-control': 'no-store' }
        )
      } catch (e) {
        return send(
          res,
          e.statusCode || 502,
          'application/json; charset=utf-8',
          JSON.stringify({ error: e.message })
        )
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/review') {
      try {
        const raw = await readRequestBody(req, 32768)
        const input = JSON.parse(raw || '{}')
        const id = String(input.id || '').trim()
        if (!id) {
          return send(res, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'id is required' }))
        }

        const result = await applyCriticAction(id, input)
        return send(
          res,
          200,
          'application/json; charset=utf-8',
          JSON.stringify(result),
          { 'cache-control': 'no-store' }
        )
      } catch (e) {
        return send(
          res,
          e.statusCode || 502,
          'application/json; charset=utf-8',
          JSON.stringify({ error: e.message })
        )
      }
    }

    if (req.method !== 'GET' && !(req.method === 'POST' && (url.pathname === '/api/issues' || url.pathname === '/api/tasks/toggle' || /^\/api\/llm\/tasks\/[^/]+\/(approve|dismiss)$/.test(url.pathname)))) return send(res, 405, 'text/plain; charset=utf-8', 'method not allowed\n', { allow: 'GET, POST' })
    if (staticFile(res, url.pathname)) return

    if (req.method === 'GET' && url.pathname === '/api/llm/tasks') {
      try {
        const tasks = await collectLlmTasks(url.searchParams.get('ns'))
        return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ humanApprovalRequired: true, assignee: '@llm', tasks }), { 'cache-control': 'no-store' })
      } catch (e) {
        return send(res, 502, 'application/json; charset=utf-8', JSON.stringify({ error: `@llm task scan failed: ${e.message}` }))
      }
    }

    if (req.method === 'GET' && url.pathname === '/api/llm/agent') {
      try {
        const tasks = await collectLlmTasks(url.searchParams.get('ns'))
        const approved = []
        for (const task of tasks.filter(task => task.status === 'approved')) {
          const spec = await loadCriticSpec(task.specId)
          approved.push({ ...task, specBody: spec.body, humanApproved: true })
        }
        return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ approvedOnly: true, instructions: 'Use sourcePath and specBody to inspect the project, carry out the approved work, and report completion back to the review thread.', tasks: approved }), { 'cache-control': 'no-store' })
      } catch (e) {
        return send(res, 502, 'application/json; charset=utf-8', JSON.stringify({ error: `@llm agent feed failed: ${e.message}` }))
      }
    }

    const llmApproveRoute = /^\/api\/llm\/tasks\/([^/]+)\/approve$/.exec(url.pathname)
    if (req.method === 'POST' && llmApproveRoute) {
      try {
        const id = decodeURIComponent(llmApproveRoute[1]); const task = await findLlmTask(id)
        if (!task) return send(res, 404, 'application/json; charset=utf-8', JSON.stringify({ error: '@llm task not found' }))
        const state = readLlmState()
        if (state[id] && state[id].status === 'approved' && state[id].githubUrl) return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true, alreadyApproved: true, url: state[id].githubUrl }))
        const raw = await readRequestBody(req, 32768); const input = JSON.parse(raw || '{}'); const created = createApprovedLlmGithubWork(task, input)
        state[id] = { status: 'approved', action: created.action, title: created.title, githubUrl: created.url, approvedAt: new Date().toISOString() }; writeLlmState(state)
        return send(res, 201, 'application/json; charset=utf-8', JSON.stringify({ ok: true, humanApproved: true, url: created.url }))
      } catch (e) {
        return send(res, 502, 'application/json; charset=utf-8', JSON.stringify({ error: `@llm approval failed: ${e.message}` }))
      }
    }

    const llmDismissRoute = /^\/api\/llm\/tasks\/([^/]+)\/dismiss$/.exec(url.pathname)
    if (req.method === 'POST' && llmDismissRoute) {
      try {
        const id = decodeURIComponent(llmDismissRoute[1]); const task = await findLlmTask(id)
        if (!task) return send(res, 404, 'application/json; charset=utf-8', JSON.stringify({ error: '@llm task not found' }))
        const state = readLlmState(); state[id] = { status: 'dismissed', dismissedAt: new Date().toISOString() }; writeLlmState(state)
        return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true }))
      } catch (e) {
        return send(res, 502, 'application/json; charset=utf-8', JSON.stringify({ error: `@llm dismiss failed: ${e.message}` }))
      }
    }

    if (req.method === 'GET' && url.pathname === '/api/github-validate') {
      try {
        const project = projectForNamespace(url.searchParams.get('ns'))
        const user = JSON.parse(ghRun(['api', 'user']))
        const repo = JSON.parse(ghRun(['api', `repos/${project.repo}`]))
        const issues = loadIssues(project.repo, 'open')

        return send(
          res,
          200,
          'application/json; charset=utf-8',
          JSON.stringify({
            ok: true,
            namespace: project.namespace,
            repo: repo.full_name || project.repo,
            url: repo.html_url || `https://github.com/${project.repo}`,
            login: user.login || '',
            issuesEnabled: repo.has_issues !== false,
            openIssues: Array.isArray(issues) ? issues.length : 0,
            sourcePath: project.sourcePath
          }),
          { 'cache-control': 'no-store' }
        )
      } catch (e) {
        return send(
          res,
          502,
          'application/json; charset=utf-8',
          JSON.stringify({
            error: `GitHub validation failed: ${e.message}`
          }),
          { 'cache-control': 'no-store' }
        )
      }
    }

    if (req.method === 'GET' && url.pathname === '/api/issues') {
      const state = ['open', 'closed', 'all'].includes(url.searchParams.get('state'))
        ? url.searchParams.get('state')
        : 'open'

      try {
        const project = projectForNamespace(url.searchParams.get('ns'))
        const issues = loadIssues(project.repo, state)

        return send(
          res,
          200,
          'application/json; charset=utf-8',
          JSON.stringify({
            namespace: project.namespace,
            repo: project.repo,
            issues
          }),
          { 'cache-control': 'no-store' }
        )
      } catch (e) {
        return send(
          res,
          502,
          'application/json; charset=utf-8',
          JSON.stringify({
            error: `GitHub issue lookup failed: ${e.message}`
          })
        )
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/issues') {
      try {
        const raw = await readIssueBody(req)
        const form = new URLSearchParams(raw)

        const title = String(form.get('title') || '').trim()
        const description = String(form.get('description') || '').trim()
        const type = String(form.get('type') || 'bug').trim()
        const spec = String(form.get('spec') || '').trim()
        const project = projectForNamespace(form.get('namespace'))

        if (!title) {
          return send(
            res,
            400,
            'application/json; charset=utf-8',
            JSON.stringify({ error: 'Issue title is required' })
          )
        }

        if (!description) {
          return send(
            res,
            400,
            'application/json; charset=utf-8',
            JSON.stringify({ error: 'Issue description is required' })
          )
        }

        const branch = (() => {
          try {
            return execFileSync(
              '/usr/bin/git',
              ['-C', project.sourcePath, 'branch', '--show-current'],
              { encoding: 'utf8' }
            ).trim()
          } catch {
            return ''
          }
        })()

        const commit = (() => {
          try {
            return execFileSync(
              '/usr/bin/git',
              ['-C', project.sourcePath, 'rev-parse', '--short', 'HEAD'],
              { encoding: 'utf8' }
            ).trim()
          } catch {
            return ''
          }
        })()

        const issueBody = [
          '## Description',
          '',
          description,
          '',
          '## SpecDoc context',
          '',
          `- Type: ${type}`,
          spec ? `- Specification: ${spec}` : null,
          `- Repository: ${project.repo}`,
          branch ? `- Branch: ${branch}` : null,
          commit ? `- Commit: ${commit}` : null,
          `- Reported from: SpecBoard`,
          ''
        ].filter(value => value != null).join('\n')

        const result = ghRun([
          'issue', 'create',
          '--repo', project.repo,
          '--title', title,
          '--body', issueBody
        ])

        const issueUrl = result
          .split(/\r?\n/)
          .find(line => line.startsWith('https://github.com/')) || result

        return send(
          res,
          201,
          'application/json; charset=utf-8',
          JSON.stringify({
            ok: true,
            url: issueUrl
          })
        )
      } catch (e) {
        return send(
          res,
          502,
          'application/json; charset=utf-8',
          JSON.stringify({
            error: `GitHub issue creation failed: ${e.message}`
          })
        )
      }
    }


    if (req.method === 'POST' && url.pathname === '/api/tasks/toggle') {
      const raw = await readRequestBody(req, 32768)
      const input = JSON.parse(raw || '{}')
      const data = await sourcePostJson('/api/tasks/toggle', input)
      markdownTaskCache.expires = 0
      return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(data), { 'cache-control': 'no-store' })
    }

    if (url.pathname === '/statusz') {
      const data = await loadSpecs(true)
      return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true, source: SOURCE, publicOnly: PUBLIC_ONLY, specs: data.specs.length, at: data.at }))
    }

    if (url.pathname === '/api/tasks') {
      const data = await loadMarkdownTasks()
      const tasks = filterMarkdownTasks(data.tasks, url.searchParams)
      return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ tasks, next: null, at: data.at, stale: false }))
    }

    if (url.pathname === '/api/specs') {
      const data = await loadSpecs()
      const specs = filterSpecs(data.specs, url.searchParams)
      return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ specs, next: null, at: data.at, stale: false }))
    }

    if (url.pathname !== '/') return send(res, 404, 'text/plain; charset=utf-8', 'not found\n')
    if (url.searchParams.get('mode') === 'tasks') {
      const data = await loadMarkdownTasks()
      return send(res, 200, 'text/html; charset=utf-8', taskPage(data.tasks, url.searchParams, data.at), { 'cache-control': 'no-store' })
    }
    const data = await loadSpecs()
    return send(res, 200, 'text/html; charset=utf-8', page(data.specs, url.searchParams, data.at), { 'cache-control': 'no-store' })
  } catch (e) {
    if (e.statusCode === 429) return send(res,429,'text/plain; charset=utf-8',e.message,{'retry-after':String(e.retryAfterSeconds),'cache-control':'no-store'})
    console.error(e)
    return send(res, 502, 'text/plain; charset=utf-8', `board source error: ${e.message}\n`)
  }
})

server.listen(PORT, HOST, () => {
  console.log(`SpecDoc HD2 board listening on http://${HOST}:${PORT}`)
  console.log(`Adapter source: ${SOURCE}`)
  console.log(`Public-only: ${PUBLIC_ONLY}`)
})
