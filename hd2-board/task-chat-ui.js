;(function () {
  const get = id => document.getElementById('task-chat-' + id)
  const note = get('note'), form = get('form'), input = get('input'), messages = get('messages'), status = get('status')
  const send = get('send'), proposal = get('proposal'), ops = get('ops'), apply = get('apply'), discard = get('discard')
  const terminal = get('terminal'), terminalPanel = get('terminal-panel')
  let history = [], planId = null, busy = false
  function trace (text) {
    const follow = terminal.scrollHeight - terminal.scrollTop - terminal.clientHeight < 32
    // Text only; never interpret model output as HTML or terminal escape sequences.
    const clean = String(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
    terminal.textContent = (terminal.textContent + clean).slice(-65536)
    if (follow) terminal.scrollTop = terminal.scrollHeight
  }
  async function streamPlan (payload) {
    const r = await fetch('/api/tasks/chat/plan-stream', { method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(payload) })
    if (!r.ok) { const d = await r.json(); throw new Error(d.error || 'Task chat request failed') }
    if (!r.body || !/application\/x-ndjson/i.test(r.headers.get('content-type') || '')) throw new Error('Hermes stream unavailable; reload the Board')
    const reader = r.body.getReader(), decoder = new TextDecoder()
    let buffer = '', result, gotResult = false, lastChannel = ''
    function line (raw) {
      if (!raw.trim()) return
      const event = JSON.parse(raw)
      if (event.type === 'delta' || event.type === 'reasoning') {
        if (lastChannel !== event.type) trace(event.type === 'reasoning' ? '\n[Gemma reasoning]\n' : '\n[Gemma response]\n')
        lastChannel = event.type; trace(event.text)
      } else if (event.type === 'status') { lastChannel = ''; trace('\n[Hermes] ' + event.text + '\n') }
      else if (event.type === 'error') throw new Error(event.error || 'Hermes failed')
      else if (event.type === 'result') { result = event.data; gotResult = true }
      else if (event.type !== 'heartbeat') throw new Error('Unexpected Hermes stream event')
    }
    try {
      while (true) {
        const chunk = await reader.read()
        buffer += decoder.decode(chunk.value, { stream: !chunk.done })
        let n
        while ((n = buffer.indexOf('\n')) >= 0) { const raw = buffer.slice(0, n); buffer = buffer.slice(n + 1); line(raw) }
        if (buffer.length > 1048576) throw new Error('Hermes stream event too large')
        if (chunk.done) break
      }
      line(buffer)
      if (!gotResult) throw new Error('Hermes stream ended before a validated proposal')
      return result
    } finally { try { await reader.cancel() } catch (_) {} reader.releaseLock() }
  }
  function controls () { send.disabled = busy || !!planId || !note.value; note.disabled = busy || !!planId || !Array.from(note.options).some(o => o.value); apply.disabled = discard.disabled = busy; input.disabled = busy || !!planId }
  function message (role, text) { const p = document.createElement('p'); p.textContent = (role === 'user' ? 'You: ' : 'Hermes: ') + text; messages.appendChild(p); messages.scrollTop = messages.scrollHeight; history.push({ role, text }); history = history.slice(-6) }
  async function api (path, payload) {
    const r = await fetch('/api/tasks/chat/' + path, payload ? { method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(payload) } : { cache: 'no-store' })
    const data = await r.json()
    if (!r.ok) throw new Error(data.error || 'Task chat request failed')
    return data
  }
  async function refreshBoard () {
    const r = await fetch(window.location.href, {cache: 'no-store'}); if (!r.ok) throw new Error('Board refresh failed; reload the page')
    const page = new DOMParser().parseFromString(await r.text(), 'text/html')
    for (const selector of ['.board-summary', '.board']) { const next = page.querySelector(selector), current = document.querySelector(selector); if (next && current) current.replaceWith(next) }
  }
  note.addEventListener('change', () => {
    const url = new URL(window.location.href)
    if (note.value) url.searchParams.set('list', note.value)
    else url.searchParams.delete('list')
    url.searchParams.delete('ns')
    window.location.assign(url.href)
  })
  input.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
    e.preventDefault()
    if (!send.disabled && input.value.trim()) form.requestSubmit()
  })
  form.addEventListener('submit', async e => {
    e.preventDefault(); const text = input.value.trim(); if (!text || busy || planId || !note.value) return
    const prior = history.slice(); message('user', text); input.value = ''; busy = true; controls(); status.textContent = 'Hermes is interpreting your request…'
    terminal.textContent = ''; terminalPanel.open = true; trace('[SpecDoc] Starting task planning…\n')
    try {
      const result = await streamPlan({noteId: note.value, message: text, history: prior}); message('assistant', result.reply || 'Review the proposed changes.')
      planId = result.planId; ops.replaceChildren(); proposal.hidden = !planId
      for (const op of result.operations) { const li = document.createElement('li'); li.textContent = op.action === 'add' ? 'Add: ' + op.text : op.action === 'rename' ? 'Rename: ' + op.previous + ' → ' + op.text : op.action + ': ' + op.previous; ops.appendChild(li) }
      status.textContent = planId ? 'Confirm or discard this proposal.' : 'No changes proposed.'
    } catch (err) { trace('\n[Error] ' + err.message + '\n'); status.textContent = err.message } finally { busy = false; controls() }
  })
  async function finish (confirm) {
    if (!planId || busy) return; busy = true; controls(); status.textContent = confirm ? 'Updating HedgeDoc…' : 'Discarding…'
    try { await api(confirm ? 'apply' : 'discard', {planId}); if (confirm) { message('assistant', 'Changes synced live to HedgeDoc.'); await refreshBoard() }; status.textContent = confirm ? 'Synced live; HedgeDoc saves revisions normally.' : 'Proposal discarded.' }
    catch (err) { status.textContent = err.message }
    finally { planId = null; proposal.hidden = true; busy = false; controls() }
  }
  apply.addEventListener('click', () => finish(true)); discard.addEventListener('click', () => finish(false))
  api('notes').then(data => { note.replaceChildren(); if (!data.notes.length) { const o = document.createElement('option'); o.value = ''; o.textContent = 'No public task-tagged notes found'; note.appendChild(o) } else { for (const n of data.notes) { const o = document.createElement('option'); o.value = n.id; o.textContent = n.title; note.appendChild(o) }; if (data.notes.length > 1) { const o = document.createElement('option'); o.value = ''; o.textContent = 'Choose a task list'; note.prepend(o); note.value = '' } }; const selected = new URL(window.location.href).searchParams.get('list') || '';
    if (selected && data.notes.some(n => n.id === selected)) note.value = selected;
    else if (selected) { const url = new URL(window.location.href); url.searchParams.delete('list'); window.location.replace(url.href); return }
    else if (data.notes.length === 1) { const url = new URL(window.location.href); url.searchParams.set('list', data.notes[0].id); window.location.replace(url.href); return }
    note.disabled = !data.notes.length; send.disabled = !note.value; status.textContent = 'No changes are written until you confirm.' }).catch(err => {status.textContent = err.message})
})()
