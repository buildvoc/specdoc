(()=>{
'use strict'
if(document.getElementById('sd-meters'))return
const card=document.createElement('section')
card.id='sd-meters'
card.innerHTML=`<style>
#sd-meters{font:14px system-ui;margin:12px;padding:16px;background:#102c39;color:#fff;border-radius:9px;display:flex;align-items:center;gap:20px;flex-wrap:wrap}
#sd-meters strong{display:block;font-size:26px;color:#83ecd5;font-variant-numeric:tabular-nums}
#sd-meters small{display:block;color:#d8e7ef;line-height:1.6}
#sd-meters button{background:transparent;border:1px solid #a6c4d1;padding:8px;color:white;cursor:pointer;border-radius:6px}
.sd-eff{font-variant-numeric:tabular-nums;min-width:106px;background:#eaf7f3;color:#135344}
.sd-eff button{display:block;background:white;color:#155973;font-size:12px;padding:4px;margin-top:4px;cursor:pointer}
#sd-details{font:14px system-ui;width:min(920px,90vw);color:#172f41;border:none;border-radius:12px;max-height:80vh;padding:22px}
#sd-details::backdrop{background:#13273d88}
#sd-details table{width:100%;border-collapse:collapse;margin:12px 0}
#sd-details td,#sd-details th{border-bottom:1px solid #dce5eb;text-align:right;padding:7px;font-variant-numeric:tabular-nums}
#sd-details td:first-child,#sd-details th:first-child{text-align:left}
</style><div><b>Tokens/s per watt</b><strong>—</strong><small>Tokens per joule · GPU power only</small></div>
<div style="flex:1;min-width:230px"><b id="sd-latest">Latest measured run · .169 / .185</b><small id="sd-meta">Waiting for a matching result</small><small>Decode speed ÷ average combined GPU watts during generation. CPU, RAM and storage are excluded from power.</small></div><button type="button">Refresh readings</button>`
const engine=document.getElementById('specdoc-engine-card')
if(engine)engine.after(card)
else (document.querySelector('main')||document.body).prepend(card)
const dialog=document.createElement('dialog')
dialog.id='sd-details'
document.body.append(dialog)
const make=(parent,tag,text)=>{const e=document.createElement(tag);e.textContent=text;parent.append(e);return e}
const num=(v,p=1)=>Number.isFinite(v)?v.toFixed(p):'—'
const stamp=s=>{const m=s.match(/(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d(?:\.\d{1,3})?)/);return m?Date.parse(m[1]+'T'+m[2]+'Z'):NaN}
function details(r,run){
 dialog.replaceChildren()
 const close=make(dialog,'button','Close');close.style.float='right';close.onclick=()=>dialog.close()
 make(dialog,'h2','.'+run.host+' · '+run.gpu+' · '+run.model)
 make(dialog,'p',run.date+' UTC · '+r.cpu+' · '+r.requests+' requests · '+r.samples+' samples · '+r.generation+' generation samples')
 make(dialog,'b',score(r,run)+' tokens/J · '+num(run.speed,2)+' tokens/s · '+num(r.watts)+' W during generation')
 make(dialog,'p','Sampled every '+(run.host==='185'?'0.5 s':'1 s')+' approximately. Load ends at backend readiness. Prompt includes time until first output. Generation uses streamed output or llama.cpp decode timings. Untimed samples count only toward All.')
 if(!r.watts)make(dialog,'p','Efficiency unavailable. Check for incomplete timing, concurrent requests, short runs or missing power readings.')
 const wrap=make(dialog,'div','');wrap.style.overflowX='auto'
 const table=make(wrap,'table','')
 const row=(xs,tag='td')=>{const tr=make(table,'tr','');for(const x of xs)make(tr,tag,x)}
 row(['Metric','All','Load','Prompt','Generation'],'th')
 function metric(title,key,how=[0,1]){
   const phases=['all','loading','prompt','generation']
   row([title,...phases.map(p=>{const x=r.stats[p]?.[key];return x?how.map(i=>num(x[i])).join(' / '):'—'})])
 }
 metric('Combined GPU W · avg / peak','watts')
 metric('CPU % · avg / peak','cpu')
 metric('Busiest core % · peak','core',[1])
 metric('CPU °C · peak','temp',[1])
 metric('RAM GiB · total','total',[1])
 metric('RAM GiB · peak used','used',[1])
 metric('RAM GiB · min available','available',[2])
 metric('Swap GiB · peak used','swap',[1])
 metric('Swap in + out MiB/s · avg / peak','swapio')
 for(const i of (run.host==='185'?[0]:[0,1])){
   const g='GPU'+i
   for(const [k,name,how] of [['util','usage %'],['vram','VRAM MiB · peak',[1]],['capacity','VRAM MiB · total',[1]],['temp','°C · peak',[1]],['watts','watts'],['gen','PCIe Gen · min / max',[2,1]],['width','PCIe lanes · min / max',[2,1]],['rx','PCIe RX MB/s'],['tx','PCIe TX MB/s']])metric(g+' '+name+(how?'':' · avg / peak'),g+'.'+k,how)
 }
 const drives=Object.keys(r.stats.all).filter(k=>k.endsWith('.read')).sort()
 if(!drives.length)row(['NVMe counters unavailable','—','—','—','—'])
 for(const k of drives){
   const d=k.split('.')[0]
   for(const [key,label] of [['read','read MB/s'],['write','write MB/s'],['busy','busy %'],['ms','read/write latency ms']])metric(d+' '+label+' · avg / peak',d+'.'+key)
 }
 make(dialog,'small','CPU, memory and disk counters cover the whole host. Disk latency uses completed I/O and peak interval averages. PCIe throughput is sampled. A dash means unavailable.')
 dialog.showModal()
}
function score(r,x){return r.watts>0&&x.speed>0?num(x.speed/r.watts,4):'—'}
let latest=0,active=0
const queue=[]
function pump(){while(active<2&&queue.length){active++;queue.shift()().finally(()=>{active--;pump()})}}
async function load(cell,x,tries=0){
 if(!cell.isConnected)return
 try{
 const q=await fetch('/api/specdoc-telemetry?machine='+x.host+'&start='+x.start+'&ms='+x.ms,{cache:'no-store'})
 if(!q.ok)throw Error()
 const {report:r}=await q.json()
 if(!cell.isConnected)return
 if(!r&&tries<2&&Date.now()-x.start<3600000){setTimeout(()=>{queue.push(()=>load(cell,x,tries+1));pump()},2500);return}
 cell.textContent=''
 if(!r||!r.samples||!r.gpu||!x.gpu.toUpperCase().includes(r.gpu.toUpperCase().replace(/^(NVIDIA )?(TESLA )?/,''))){cell.textContent='—';cell.title='No matching GPU measurements on .'+x.host;return}
 const value=score(r,x)
 make(cell,'b',value)
 make(cell,'button','Hardware details').onclick=e=>{e.preventDefault();e.stopPropagation();details(r,x)}
 cell.querySelector('button').type='button'
 if(x.start>latest){
   latest=x.start
   card.querySelector('strong').textContent=value
   card.querySelector('#sd-latest').textContent='.'+x.host+' · '+r.gpu+' · '+x.model+' · '+x.date+' UTC'
   card.querySelector('#sd-meta').textContent=num(x.speed,2)+' tokens/s · '+num(r.watts)+' W · '+r.generation+' generation samples'
 }
 }catch{cell.textContent='—';cell.title='Cannot read telemetry from .'+x.host}
}
function scan(){
 for(const table of document.querySelectorAll('table')){
   if(dialog.contains(table))continue
   const head=table.tHead?.rows[0]||table.rows[0]
   if(!head)continue
   const cells=row=>Array.from(row.cells).filter(c=>!c.classList.contains('sd-eff'))
   const titles=cells(head).map(c=>c.textContent.toLowerCase().replace(/\s+/g,' ').trim())
   const t=titles.findIndex(s=>s.startsWith('tokens/s')),u=titles.findIndex(s=>s.startsWith('started utc')),g=titles.indexOf('gpu'),m=titles.indexOf('ai model'),b=titles.findIndex(s=>s.includes('build and settings'))
   if(Math.min(t,u,g,m,b)<0)continue
   if(!head.querySelector('.sd-eff')){
     const h=document.createElement('th');h.className='sd-eff';h.textContent='Tokens/s/W';h.title='Generated tokens per joule of GPU energy';cells(head)[t].after(h)
   }
   for(const tr of table.rows){
     if(tr===head)continue
     const a=cells(tr)
     if(a.length!==titles.length)continue
     const date=a[u].textContent.trim(),settings=a[b].textContent
     const x={date,start:stamp(date),speed:parseFloat(a[t].textContent),model:a[m].textContent.trim(),gpu:a[g].textContent.trim().split(/(?:1|2)\s*GPU\s*devices?/i)[0].trim(),ms:Math.round(1000*Number(settings.match(/\b(\d+(?:\.\d+)?)\s*s\b/)?.[1]))}
     const hosts=new Set(Array.from(settings.matchAll(/\((169|185)\)|192\.168\.1\.(169|185)\b/g),m=>m[1]||m[2]))
     x.host=hosts.size===1?[...hosts][0]:null
     const key=JSON.stringify(x)+settings
     const prev=tr.querySelector('.sd-eff')
     if(prev?.dataset.key===key&&prev._sdBound)continue
     prev?.remove()
     const cell=document.createElement('td');cell.className='sd-eff';cell.dataset.key=key;cell._sdBound=true;cell.textContent='—';a[t].after(cell)
     if(!x.host||!Number.isFinite(x.start)||!(x.ms>=1000&&x.ms<=3600000)||Date.now()-x.start>90*86400000)continue
     queue.push(()=>load(cell,x))
   }
 }
 pump()
}
let timer
new MutationObserver(()=>{clearTimeout(timer);timer=setTimeout(scan,180)}).observe(document.body,{childList:true,subtree:true})
card.querySelector('button').onclick=()=>{latest=0;document.querySelectorAll('td.sd-eff').forEach(c=>c.remove());scan()}
scan()
})()
