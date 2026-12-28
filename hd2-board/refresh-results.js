'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')

async function readRuns (dir) {
  const runs = new Map()
  let skipped = 0
  async function load (file) {
    try {
      const r = JSON.parse(await fs.readFile(file, 'utf8'))
      if (!/^\d{8}-\d{6}-[\w-]+$/.test(r.run) || !['complete','failed','stopped'].includes(r.status) ||
          !/^(hedgedoc|coolercontrol|dashy|source)-/.test(String(r.workload)) || !/^\d{1,3}$/.test(r.target)) return
      runs.set(r.run, r)
    } catch (err) {
      if (err.code !== 'ENOENT') skipped++
    }
  }
  await load(path.join(dir, 'latest.json'))
  try {
    const folders = (await fs.readdir(dir, { withFileTypes: true }))
      .filter(d => d.isDirectory() && /^\d{8}-\d{6}-[\w-]+$/.test(d.name))
    for (let i = 0; i < folders.length; i += 12) {
      await Promise.all(folders.slice(i, i + 12).map(d => load(path.join(dir, d.name, 'result.json'))))
    }
  } catch (err) {
    if (err.code !== 'ENOENT') skipped++
  }
  return { rows: [...runs.values()].sort((a, b) => b.run.localeCompare(a.run)), skipped }
}

module.exports = async function refreshResults (html, dir, esc) {
  const { rows, skipped } = await readRuns(dir)
  const compare=require('./project-compare')
  const lab=await compare.load(path.join(dir,'../pocketflow-lab'))
  rows.push(...lab)
  const epoch=r=>r.when||Date.parse(r.run.replace(/^(....)(..)(..)-(..)(..)(..)-.*$/, '$1-$2-$3T$4:$5:$6Z'))
  rows.sort((a,b)=>epoch(b)-epoch(a))
  const number = (n, unit = '') => Number.isFinite(n) ? n.toLocaleString('en-GB', { maximumFractionDigits: 2 }) + unit : '—'
  const duration = n => Number.isFinite(n) ? (n < 60 ? number(n, ' s') :
    Math.floor(n / 60) + 'm ' + number(n % 60, 's')) : '—'
  const stamp = r => r.when ? new Date(r.when).toISOString().slice(0,19).replace('T',' ') : r.run.replace(/^(....)(..)(..)-(..)(..)(..)-.*$/, '$3/$2/$1 $4:$5:$6')
  const engine = r => r.engine === 'llama' ? 'llama.cpp' : esc(r.engine)
  const label = r => esc(r.project || 'HedgeDoc 2') + ' · ' + (['website-v1','website-v2'].includes(r.workload) ? (r.workload==='website-v2'?'Liphook v2 · ':'Denver v1 · ')+number(r.context)+' ctx' : r.workload==='pocketflow' ? 'PocketFlow · '+(r.sample?'sample':'all code')+' · '+number(r.source_files)+' files · '+number(r.context)+' ctx' : r.workload.endsWith('-project-v1') ? number(r.source_files) + ' files · ' : 'Alias sample · ') + '.' + esc(r.target) + ' · ' + esc(r.model || r.engine || 'Unknown')
  const gpus = r => Object.entries(r.peaks || {}).filter(([, g]) => g && typeof g === 'object')
  function gpuRows (r) {
    return gpus(r).map(([id, g]) => `<div class="hr-gpu"><b>GPU ${esc(id)} · ${esc(g.name)}</b>
      <div>Peaks · ${number(g.busy_pct, '%')} load · ${number(g.vram_MiB, ' MiB')} · ${number(g.watts, ' W')}</div></div>`).join('') ||
      '<div class="hr-gpu">GPU readings unavailable</div>'
  }
  const seen = new Set()
  const latest = rows.filter(r => {
    const key = JSON.stringify([r.directory, r.target, r.engine, r.model, r.workload, r.revision, r.context,r.sample,r.cache,r.temperature,r.build?.id, gpus(r).map(([,g]) => g.name)])
    if (r.status !== 'complete' || seen.has(key)) return false
    seen.add(key)
    return true
  })
  const cards = latest.map(r => `<article>
    <h3>${label(r)}</h3><small>${engine(r)} · ${stamp(r)} · ${esc(String(r.revision || '').slice(0, 8))}</small>
    <dl><div><dt>Elapsed</dt><dd>${duration(r.seconds)}</dd></div>
    <div><dt>Pages</dt><dd>${number(r.pages)}</dd></div>
    <div><dt>Output tokens/s</dt><dd>${number(r.output_tokens_per_api_second)}</dd></div></dl>
    ${['website-v1','website-v2'].includes(r.workload)?'<p>'+require('./website-preview').links(r.id)+'</p><b>Generation '+number(r.calls[0]?.seconds,' s')+'</b>':''}
    ${r.when?'<div class="hr-gpu"><b>'+esc(require('./system-memory').summary(r.telemetry))+'</b></div>':''}
    ${gpuRows(r)}</article>`).join('')
  const history = rows.map(r => `<tr><td>${stamp(r)}</td><td>${label(r)}<br>${engine(r)}</td>
    <td>${esc(r.status)}</td><td>${number(r.seconds, ' s')}</td><td>${number(r.pages)}</td>
    <td>${number(r.output_tokens_per_api_second)}</td><td>${gpuRows(r)}</td></tr>`).join('')
  const panel = `<section id="refresh-results" aria-labelledby="hr-heading">
    <style>
    #refresh-results{background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:14px;padding:18px;margin:0 0 18px;overflow-wrap:anywhere}
    #refresh-results h2,#refresh-results h3,#refresh-results dd{margin:0}
    #refresh-results p,#refresh-results small,#refresh-results dt{color:var(--muted);font-size:14px}
    #refresh-results .hr-top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px}
    #refresh-results a,#refresh-results summary{color:var(--accent);font-weight:600;cursor:pointer}
    #refresh-results .hr-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,390px),1fr));gap:12px}
    #refresh-results article{border-radius:10px;background:var(--canvas);border:1px solid var(--border);padding:15px}
    #refresh-results dl{display:flex;flex-wrap:wrap;gap:12px 28px;margin:14px 0}
    #refresh-results dd{font-size:20px;font-weight:600;font-variant-numeric:tabular-nums}
    #refresh-results article .hr-gpu{border-top:1px solid var(--border);padding-top:9px;margin-top:8px;font-size:14px}
    #refresh-results details{margin-top:14px}
    #refresh-results .hr-scroll{overflow:auto;max-height:400px}
    #refresh-results table{width:100%;white-space:nowrap;font-size:14px}
    </style>
    <div class="hr-top"><h2 id="hr-heading">Project benchmarks</h2><a href="#pf-lab">Open LLM test ↑</a></div>
    <p>Latest completed run per setup · Speed includes prompt processing time.</p>
    ${skipped ? '<p>Some saved results could not be read.</p>' : ''}
    ${cards ? '<div class="hr-cards">' + cards + '</div>' : '<p>No completed project runs yet.</p>'}
    ${history ? `<details><summary>Run history (${rows.length})</summary>
    <div class="hr-scroll"><table><thead><tr><th>Started</th><th>Target and model</th><th>Status</th><th>Elapsed</th><th>Pages</th><th>Output tokens/s</th><th>GPU peaks</th></tr></thead>
    <tbody>${history}</tbody></table></div></details>` : ''}
    </section>`
  const overview=await require('./builder-summary').render(path.dirname(dir),lab)
  return html.replace('<h2>Compare GPUs</h2>',m=>m+'<p id="pf-cache-warning" role="status"></p>'+compare.render(lab,esc))
    .replace('<section><h2>Stress test</h2>', original => overview + panel + original)
}
