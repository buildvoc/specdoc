'use strict'
const fs=require('node:fs/promises')
const path=require('node:path')
const cache=path.resolve(__dirname,'../logs/compare-builds.json')
let inflight
async function builds(get) {
  if(inflight)return inflight
  inflight=(async()=>{
    try{
      const entries=await get()
      if(!Array.isArray(entries)) throw Error('Invalid benchmark list')
      const rows=entries.map(({id,ip,title,history})=>({id,ip,title,history,historyOnly:true}))
      try{
        await fs.mkdir(path.dirname(cache),{recursive:true})
        await fs.writeFile(cache+'.tmp',JSON.stringify({at:new Date().toISOString(),rows}),{mode:0o600})
        await fs.rename(cache+'.tmp',cache)
      }catch{console.warn('Could not cache GPU comparisons')}
      return entries
    } catch(e) {
      if(!/timeout|timed out|aborted/i.test(e.message))throw e
      const saved=await fs.readFile(cache,'utf8').then(JSON.parse).catch(()=>null)
      if(!saved?.rows?.length)throw e
      return saved.rows.map(row=>({...row,historyOnly:true,cachedAt:saved.at}))
    }
  })()
  try{return await inflight}finally{inflight=null}
}
async function identify(base){
  const saved=await fs.readFile(cache,'utf8').then(JSON.parse).catch(()=>null)
  if(!saved||Date.now()-Date.parse(saved.at)>300000)return null
  const rows=saved.rows.filter(r=>r.ip===new URL(base).hostname)
  if(rows.length===1)return {id:rows[0].id,title:rows[0].title,matchedAt:saved.at}
  return null
}
function convert(r){
  const calls=r.calls||[]
  const sum=k=>calls.length&&calls.every(c=>Number.isFinite(c[k]))?calls.reduce((n,c)=>n+c[k],0):null
  const elapsed=sum('seconds'), output=sum('output'), speed=elapsed&&output!=null?output/elapsed:null
  const decodeTime=sum('decodeMs')|| (calls.length&&calls.every(c=>c.decode>0&&c.output>0)?calls.reduce((n,c)=>n+1000*c.output/c.decode,0):null)
  const measured=calls.length&&calls.every(c=>c.decode>0&&c.decodeMs>0)
    ? calls.reduce((n,c)=>n+c.decode*c.decodeMs,0)/decodeTime : null
  const ip=new URL(r.base).hostname
  const t=r.telemetry||{}
  return {...r,run:r.id,when:Date.parse(r.started),ip,target:ip.split('.').pop(),engine:r.ollama?'ollama':'llama',
    ...(['website-v1','website-v2'].includes(r.workload)?{project:'Cedar Street Bikes',pages:r.websiteBytes?1:null}:
      {workload:'pocketflow',project:path.basename(r.directory),source_files:r.files,pages:r.chapters!=null?r.chapters+1:null}),
    status:r.status==='running'?'unfinished':r.status,peaks:t.peaks||{},watts:t.meanWatts,output_tokens_per_api_second:speed,
    prompt:sum('prompt'),output,decode:measured??(decodeTime&&output!=null?1000*output/decodeTime:null),
    efficiency:t.meanWatts>0&&speed!=null?speed/t.meanWatts:null}
}
async function load(dir){
  const folders=await fs.readdir(dir,{withFileTypes:true}).catch(()=>[])
  const rows=[]
  for (const entry of folders){
    if(!entry.isDirectory()||!/^\d{13}-[\w-]+$/.test(entry.name)) continue
    try{
      const r=JSON.parse(await fs.readFile(path.join(dir,entry.name,'result.json'),'utf8'))
      if(r.id===entry.name&&r.status!=='running')rows.push(convert(r))
    }catch(e){console.warn('Cannot read PocketFlow run',entry.name)}
  }
  return rows.sort((a,b)=>b.when-a.when)
}
function diagnostics(t,esc){
  if(!t?.samples)return '—'
  const sys=t.system||{}
  const num=(item,key='high',scale=1)=>Number.isFinite(item?.[key])?(item[key]/scale).toFixed(1):'—'
  const pair=item=>num(item,'mean')+' / '+num(item)
  const lines=[
    'CPU mean / peak '+pair(sys.cpu)+'% · busiest core peak '+num(sys.core)+'%',
    'I/O wait mean / peak '+pair(sys.iowait)+'%',
    'RAM peak '+num(sys.used,'high',1024)+' GiB · minimum available '+num(sys.available,'low',1024)+' GiB',
    'Swap peak '+num(sys.swap)+' / '+num(sys.swapTotal)+' MiB · peak in / out '+num(sys.pswpin)+' / '+num(sys.pswpout)+' MiB/s'
  ]
  for(const [name,d] of Object.entries(t.disks||{})){
    lines.push(name+' · read/write peaks '+num(d.read)+' / '+num(d.write)+' MiB/s · '+num(d.iops)+' peak IOPS · '+num(d.busy)+'% peak busy')
  }
  for(const [id,g] of Object.entries(t.peaks||{})){
    const m=g.sensors||{}
    const flags=Object.keys(m).filter(k=>k.startsWith('reason_'))
    const reasons=flags.filter(k=>m[k].high>0).map(k=>k.slice(7).replaceAll('_',' '))
    lines.push('GPU '+id+' · '+g.name+' · load mean / peak '+pair(m.util)+'%',
      'Graphics min / mean / max '+num(m.clock,'low')+' / '+pair(m.clock)+' MHz · memory '+pair(m.memoryClock)+' MHz mean / peak',
      'PCIe peak link Gen '+num(m.generation)+' × '+num(m.width)+' · sampled RX / TX peaks '+num(m.rx)+' / '+num(m.tx)+' kB/s',
      'Clock limits observed · '+(reasons.join(', ')||(flags.length?'None among reported flags':'—')))
  }
  return '<details style="min-width:160px;white-space:normal"><summary style="cursor:pointer">CPU '+num(sys.cpu,'mean')+'% · '+t.samples+' samples</summary><div style="width:340px;line-height:1.65">'+lines.map(s=>'<div>'+esc(s)+'</div>').join('')+'</div></details>'
}
function render(rows,esc){
  const n=x=>Number.isFinite(x)?x.toFixed(2):'—'
  const data=rows.filter(r=>r.status==='complete').map(r=>{
    const gpu=Object.values(r.peaks).map(g=>[g.name,g.uuid,g.total&&g.total+' MiB',g.temp!=null&&g.temp+' °C',g.vram_MiB!=null&&g.vram_MiB+' MiB used',g.watts!=null&&g.watts+' W peak'].filter(Boolean).join(' · ')).join(' / ')
    const web=['website-v1','website-v2'].includes(r.workload)
    const setup=web?[r.workload==='website-v2'?'Liphook v2':'Denver v1',r.project,r.engine,r.model,r.context+' ctx','temp '+r.temperature,r.cache?'KV on':'KV off'].join(' · '):[r.project,r.sample?'Sample':'All code',r.source_files+' files',r.revision?.slice(0,10),r.engine,r.model,r.context+' ctx','temp '+r.temperature,r.cache?'KV on':'KV off'].join(' · ')
    const build=[r.publicName,r.build?.title,r.build?.id,r.ip,r.telemetry?.hardware?.machine,r.telemetry?.hardware?.cpu,r.telemetry?.hardware?.ram&&r.telemetry.hardware.ram+' GiB'].filter(Boolean).join(' · ')
    const values=[setup,build,gpu||'Unrecorded',r.started.slice(0,19).replace('T',' '),r.pages,r.prompt,r.output,n(r.seconds),n(r.output_tokens_per_api_second),n(r.decode),n(r.watts),n(r.efficiency)]
    const cells=values.map(x=>'<td>'+esc(String(x??'—'))+'</td>')
    if(web)cells[0]='<td>'+esc(setup)+'<br>'+require('./website-preview').links(r.id)+'<br>First text '+n(r.calls[0]?.firstText)+' s · generation '+n(r.calls[0]?.seconds)+' s</td>'
    const mem=require('./system-memory').memory(r.telemetry)
    cells.splice(2,0,'<td style="min-width:145px">'+n(mem.peakUsedGiB)+' / '+n(mem.totalGiB)+' GiB<br>Min available '+n(mem.minAvailableGiB)+' GiB<br>Peak swap '+n(mem.peakSwapMiB)+' MiB</td>','<td>'+diagnostics(r.telemetry,esc)+'</td>')
    return '<tr>'+cells.join('')+'</tr>'
  }).join('')
  return `<div id="pf-compare"><h3>LLM tests · GPUs and builds</h3>
    <p>Match revision, sample, model and settings. Build labels use a unique scanned IP match at test time. Power covers all GPUs during model calls. Expand Build diagnostics for host-wide measurements during model calls. PCIe rates are samples, and brief events can be missed. Missing measurements show as —.</p>
    <label>Filter tests <input type="search" id="pf-filter" placeholder="Project, model, GPU or build"></label>
    <div style="overflow:auto;max-height:440px"><table style="min-width:1450px"><thead><tr>
    <th>Project and settings</th><th>Build / inference host</th><th>System RAM<br>Peak / total</th><th>Build diagnostics</th><th>GPU devices and peaks</th><th>Started UTC</th><th>Pages</th><th>Prompt tokens</th><th>Output tokens</th><th>Total s</th><th>Output tok/s incl. prompt</th><th>Decode tok/s</th><th>Mean W</th><th>Output tok/J</th></tr></thead>
    <tbody>${data||'<tr><td colspan="14">No completed LLM tests.</td></tr>'}</tbody></table></div>
    <h3>Saved stress tests</h3></div>`
}
module.exports={load,render,builds,identify,convert}
