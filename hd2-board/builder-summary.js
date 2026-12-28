'use strict'
const fs=require('node:fs/promises')
const path=require('node:path')
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
const tier=n=>!Number.isFinite(n)||n<=0?'Unrated':n>=50?'Pro':n>=30?'Advanced':n>=15?'Everyday':'Entry level'
const seconds=n=>Number.isFinite(n)&&n>0?n.toFixed(1)+' s':'—'
const keyOf=values=>JSON.stringify(values)
function profiles(rows,builds){
  const groups=new Map()
  function add(build,model,ids,gpu,item){
    const machine=build.id||build.ip
    const hardware=ids.length?ids.slice().sort():[gpu||'unknown',item.type]
    const k=keyOf([machine,model,hardware])
    if(!groups.has(k))groups.set(k,{build,model,gpu,items:[]})
    groups.get(k).items.push(item)
  }
  for(const r of rows){
    if(r.status!=='complete')continue
    const dev=Object.values(r.peaks||{})
    const ids=dev.map(g=>g.uuid).filter(x=>/^GPU-/i.test(x))
    const label=dev.map(g=>g.name).join(' + ')
    const build={...r.build,ip:r.ip}
    const type=r.workload==='website-v2'?'Liphook v2':r.workload==='website-v1'?'Denver v1':r.project+(r.sample?' sample':' full')
    const config=keyOf([r.workload,r.directory,r.revision,r.sample,r.source_files,r.context,r.cache,r.temperature,r.base])
    add(build,r.model,ids.length===dev.length?ids:[],label,{type,config,date:r.started,speed:r.decode,r})
  }
  for(const b of builds){
    for(const h of b.history||[]){
      const ids=(h.uuid||[]).filter(x=>/^GPU-/i.test(x))
      add(b,h.model,ids.length===h.devices?ids:[],h.gpu,{date:h.date,type:'Stress',speed:Number(h.decode),h,config:keyOf(['stress',h.work,h.elapsed])})
    }
  }
  const result=[]
  for(const g of groups.values()){
    g.items.sort((a,b)=>Date.parse(b.date)-Date.parse(a.date))
    const recent=g.items[0]
    const valid=g.items.filter(x=>x.config===recent.config&&Number.isFinite(x.speed)&&x.speed>0).slice(0,3)
    const ns=valid.map(x=>x.speed).sort((a,b)=>a-b)
    const speed=ns.length===2?(ns[0]+ns[1])/2:ns[Math.floor(ns.length/2)]
    result.push({...g,recent,speed,tier:tier(speed),count:ns.length})
  }
  return result.sort((a,b)=>Date.parse(b.recent.date)-Date.parse(a.recent.date))
}
function card(g){
  const {recent:x,items}=g
  const stress=items.find(i=>i.h)?.h
  const site=items.find(i=>i.r?.workload?.startsWith('website-'))
  const docs=items.find(i=>i.r?.workload==='pocketflow')
  const label=g.build.title?.replace(/^BUILD-[\w]+\s*-\s*/i,'')||g.build.ip||g.build.id
  const stamp=String(x.date).slice(0,10)
  const link=site&&/^\d{13}-[\w-]{6}$/.test(site.r.id)?'<a target="_blank" rel="noopener noreferrer" href="/api/pocketflow-lab?preview='+site.r.id+'">Review '+site.type+' ↗</a>':''
  const row=(k,v)=>'<div><dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd></div>'
  const rows=[
    site&&row(site.type+' · generation',seconds(site.r.calls[0]?.seconds)),
    site&&row('First visible text',seconds(site.r.calls[0]?.firstText)),
    docs&&row(docs.type+' · total',seconds(docs.r.seconds)),
    stress&&row('Sustained decode',stress.decode+' tok/s'),
    stress?.times?.Invitation&&row('Invitation',seconds(stress.times.Invitation)),
    stress?.times?.Essay&&row('500-word essay',seconds(stress.times.Essay))
  ].filter(Boolean)
  const use={'Entry level':'Short replies and simple edits',Everyday:'Routine writing and summaries',Advanced:'Longer drafts and coding assistance',Pro:'Frequent long-form generation',Unrated:'Run a test that reports decode speed'}
  const grade=['Entry level','Everyday','Advanced','Pro'].indexOf(g.tier)
  return `<article><small>${esc(stamp)} · ${esc(g.build.id||'Host only')}</small>
    <h3>${esc(label)}</h3><div>${esc(g.gpu||'GPU unrecorded')} · ${esc(g.model)}</div>
    <div class="bs-grade"><strong>${g.tier}</strong><span>${g.count?g.speed.toFixed(1)+' decode tok/s':'No measured decode'}</span></div>
    <div class="bs-track" aria-hidden="true">${[0,1,2,3].map(i=>i<=grade?'<i class="on"></i>':'<i></i>').join('')}</div>
    <div style="margin:8px 0">${use[g.tier]}</div><small>${esc(x.type)}${x.r?' · '+esc(x.r.context)+' context':''} · ${g.count===3?'3 matching runs':'Provisional · '+g.count+' matching run'+(g.count===1?'':'s')}</small>
    <dl>${rows.join('')}</dl>${link}</article>`
}
async function render(dir,rows){
  const saved=await fs.readFile(path.join(dir,'compare-builds.json'),'utf8').then(JSON.parse).catch(()=>null)
  const list=profiles(rows,saved?.rows||[])
  const seen=new Set(),latest=[],past=[]
  for(const g of list){
    const key=g.build.id||g.build.ip
    ;(seen.has(key)?past:latest).push(card(g))
    seen.add(key)
  }
  return `<section id="builder-overview"><style>
#builder-overview{padding:18px;margin:12px 0;background:var(--surface);border:1px solid var(--border);border-radius:14px}
#builder-overview h2,#builder-overview h3,#builder-overview dd{margin:0}
#builder-overview h3{margin:5px 0}
.bs-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(330px,100%),1fr));gap:12px;margin:12px 0}
.bs-cards article{background:var(--canvas);border:1px solid var(--border);padding:16px;border-radius:12px;overflow-wrap:anywhere}
.bs-grade,.bs-cards dl>div{display:flex;gap:8px;flex-wrap:wrap;justify-content:space-between;align-items:baseline}
.bs-grade{margin:14px 0 6px}.bs-grade strong{font-size:24px}.bs-cards dd{font-weight:600}
.bs-cards dl>div{padding:6px 0;border-top:1px solid var(--border)}
.bs-track{display:flex;gap:4px;margin-bottom:8px}.bs-track i{flex:1;height:6px;border-radius:4px;background:#b3bdc655}.bs-track .on{background:#098570}
#builder-overview summary,.bs-fold>summary{cursor:pointer;font-weight:600;padding:8px 0}
.bs-fold{margin:10px 0}.bs-fold>summary{border:1px solid var(--border);border-radius:9px;padding:12px;background:var(--surface)}
</style><h2>Build overview</h2>
<p>Local AI speed for the model shown. Latest completed setup per build. Suggested uses reflect speed only. Compare the same model and workload.</p>
<div class="bs-cards">${latest.join('')||'Run a website, project or stress test to see a rating.'}</div>
${past.length?'<details><summary>Earlier configurations ('+past.length+')</summary><div class="bs-cards">'+past.join('')+'</div></details>':''}
<details><summary>How the speed tiers work</summary>
<p>SpecDoc uses the median measured decode speed of up to three recent runs matching the latest setup. Fewer than three is provisional. Website versions, project revisions and stress tests are scored separately.</p>
<p>Entry level below 15 · Everyday 15 to under 30 · Advanced 30 to under 50 · Pro 50 or more tokens per second. These are local guidelines for generation speed. Review website quality separately.</p>
<p>Each task shows its latest matching hardware and model result. Stress history saved ${esc(saved?.at?.slice(0,16).replace('T',' ')||'when builds load')}.</p></details></section>`
}
module.exports={render,profiles,tier}
