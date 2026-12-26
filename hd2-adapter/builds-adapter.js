'use strict'
const crypto=require('crypto')
const inventory=require('./inventory-adapter')
const scalar=(s,k)=>new RegExp('^'+k+':[ \\t]*([^\\r\\n]*)','m').exec(s)?.[1]?.trim().replace(/^(["'])(.*)\1$/,'$2')||''
const front=s=>/^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(s)
const clean=s=>String(s??'').replace(/[\r\n|<>`\[\]\\]/g,' ').trim()
let busy=false
async function catalog(ctx,specIds=null){
 const owned=await ctx.hdFetchJson('/api/v2/me/notes'); if(!Array.isArray(owned))throw Error('Invalid notes')
 const builds=[],specs=[],used=new Map()
 for(const n of owned){const tags=ctx.normalizeTags(n.tags),id=ctx.primaryAlias(n);if(!id||tags.some(t=>['memex-wiki','memex-source-summary'].includes(t)))continue
 const isBuild=tags.includes('build')||/^build-[a-f0-9]+$/i.test(id)
 if(!isBuild&&(!tags.includes('spec')||(specIds!==null&&!specIds.has(id))))continue
 // Only the read-only picker needs this summary. Creation reads fresh bodies.
 if(!isBuild && specIds===null && typeof ctx.readItem==='function'){
   const info=await ctx.readItem(n,'spec-summary:'+id,async()=>{
     const raw=await ctx.hdFetchJson('/api/v2/notes/'+encodeURIComponent(id))
     if(typeof raw?.content!=='string')throw Error('Missing note content')
     const meta=front(raw.content)?.[1]||''
     return {top:scalar(meta,'kind')==='top-level',repo:scalar(meta,'github-repo')}
   })
   if(info.top)specs.push({id,title:String(n.title||id),repo:info.repo,url:ctx.HD2_URL+'/n/'+encodeURIComponent(id)})
   continue
 }
 const raw=await ctx.hdFetchJson('/api/v2/notes/'+encodeURIComponent(id));const content=raw?.content;if(typeof content!=='string')throw Error('Missing note content');const fm=front(content);if(!fm)continue
 if(tags.includes('build')||/^build-[a-f0-9]+$/i.test(id)){const rows=content.split(/\r?\n/).filter(l=>/^\|\s*HP-\d+\s*\|/i.test(l));for(const row of rows){const cells=row.split('|').slice(1,-1).map(x=>x.trim());const qty=Number(cells[2]);if(!Number.isSafeInteger(qty)||qty<1)throw Error('Invalid build allocation: '+id);used.set(cells[0].toUpperCase(),(used.get(cells[0].toUpperCase())||0)+qty)}builds.push({id,...(ctx.nvmeCompare&&raw?.metadata?.permissions?.publiclyVisible===false?{drives:nvmeSnapshot(content),scanIP:content.split('<!-- specdoc-hardware-start -->')[1]?.match(/^\| Scan \| [^·\r\n]+ · (192\.168\.1\.\d{1,3})(?: · | \|)/m)?.[1]||''}:{}),...(ctx.discoveryIdentity&&raw?.metadata?.permissions?.publiclyVisible===false?{scanRevision:revision(content),...(ctx.wantHistory?{history:gpuHistory(content)}:{}),reserved:rows.map(line=>line.split('|')[1].trim().toUpperCase()),machineSerial:scalar(fm[1],'system_serial')||scalar(fm[1],'chassis_serial')} : {}),current:!/^current:[ \t]*false(?:[ \t]+#[^\r\n]*)?[ \t]*$/mi.test(fm[1]),title:scalar(fm[1],'title')||id,url:ctx.HD2_URL+'/n/'+encodeURIComponent(id)})}
 else if(scalar(fm[1],'kind')==='top-level'){const body=content.slice(fm[0].length).split(/^##\s+Specifications\s*$/mi)[0].trim();specs.push({id,title:String(n.title||id),repo:scalar(fm[1],'github-repo'),body,url:ctx.HD2_URL+'/n/'+encodeURIComponent(id)})}}
 return {builds,specs,used,owned}
}
async function load(ctx){const c=await catalog(ctx,ctx.skipSpecs?new Set():null),inv=await inventory.load(ctx,c.owned);return {builds:c.builds,specs:c.specs.map(({body,...s})=>s),items:inv.items.map(x=>({...x,available:x.quantity==null?null:Math.max(0,x.quantity-(c.used.get(x.inventoryId)||0))})),failed:inv.failed}}
function money(v){if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(String(v)))throw Error('Invalid money amount');return Math.round(Number(v)*100)}
function overheadRate(v){const n=money(v);if(n>100000)throw Error('Overhead percentage must be 0–1000');return n}
const overheadCost=(base,rate)=>Math.round(base*rate/10000)
function nvmeNoteRows(rows){
 const output=[]
 const seen=new Set(rows.map(([key,value])=>key+' '+String(value).split(' ')[0]))
 for(const [field,value] of rows){
   output.push([field,value])
   if(field!=='NVMe PCIe link')continue
   const match=String(value).match(/^(\/dev\/nvme\d+)\s*·.*?Device maximum\s+(\d+(?:\.\d+)?)\s*GT\/s per lane\s*·\s*[×x](1|2|4|8|12|16|32)\s*$/i)
   if(!match)continue
   const [,dev,rate,width]=match
   const gen=[0,2.5,5,8,16,32].indexOf(Number(rate))
   if(gen<1)continue
   const mb=Math.round(Number(rate)*Number(width)*125*(gen<=2?8/10:128/130))
   for(const [name,text] of [
     ['NVMe maximum interface','PCIe Gen '+gen+' ×'+width],
     ['NVMe theoretical bandwidth',mb.toLocaleString('en-US')+' MB/s per direction (device link maximum)']
   ]){
     const key=name+' '+dev
     if(!seen.has(key)){output.push([name,dev+' · '+text]);seen.add(key)}
   }
 }
 return output
}
function withHardware(note,report){
 if(!report||!report.keys||!Array.isArray(report.rows)||!report.rows.length)throw Error('No hardware report')
 const fm=front(note)
 if(!fm)throw Error('Build YAML missing')
 const nl=note.includes('\r\n')?'\r\n':'\n'
 let meta=fm[1]
 for(const key of ['system_serial','chassis_serial','system_uuid','motherboard_serial']){
   const value=report.keys[key]
   if(!value)continue
   if(typeof value!=='string'||!/^[a-z0-9][a-z0-9._-]{2,95}$/i.test(value))throw Error('Invalid hardware identifier')
   const re=new RegExp('^'+key+':[^\\r\\n]*','gm')
   const matches=meta.match(re)||[]
   const prior=scalar(meta,key)
   if(matches.length>1||prior&&prior.toUpperCase()!==value.toUpperCase())throw Error('Check '+key+' before saving. Existing hardware differs.')
   if(matches.length===0)meta+=nl+key+': '+JSON.stringify(value)
   else if(!prior)meta=meta.replace(re,key+': '+JSON.stringify(value))
 }
 const begin='<!-- specdoc-hardware-start -->',end='<!-- specdoc-hardware-end -->'
 const escape=v=>String(v).replace(/[\x00-\x1f\x7f]/g,' ').replace(/[&<>|]/g,c=>'&#'+c.charCodeAt(0)+';').replace(/[\\`*_{}[\]~$]/g,'\\$&')
 const section=[begin,'','| Field | Reading |','|---|---|',...nvmeNoteRows(report.rows).map(([k,v])=>'| '+escape(k)+' | '+escape(v)+' |'),'',end].join(nl)
 const body=note.slice(fm[0].length)
 const left=body.indexOf(begin),right=body.indexOf(end)
 if(left!==body.lastIndexOf(begin)||right!==body.lastIndexOf(end)||(left<0)!==(right<0)||right<left)throw Error('Check hardware section markers')
 const updated=left<0?body+nl+nl+'## Detected Hardware'+nl+section+nl:body.slice(0,left)+section+body.slice(right+end.length)
 return fm[0].replace(fm[1],()=>meta)+updated
}
// Only remove the former generator's exact history format. Preserve other sections.
function withoutInlineHistory(note){
 const heading='## Discovery version history'
 const nl=note.includes('\r\n')?'\r\n':'\n'
 const lines=note.split(/\r?\n/),start=lines.indexOf(heading)
 if(start<0)return note
 const fm=front(note)
 if(!fm||!/^build_version: [1-9]\d*$/m.test(fm[1])||start!==lines.lastIndexOf(heading)||!lines.slice(0,start).includes('<!-- specdoc-hardware-end -->'))return note
 let end=start+1
 while(end<lines.length&&!/^##? /.test(lines[end]))end++
 const history=lines.slice(start+1,end).filter(s=>s.trim()&&s.trim()!=='>')
 let versions=0,group='',count=0
 for(const line of history){
   if(/^### Version [1-9]\d* · replaced \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(line)){
     if(versions&&!count)return note
     versions++;group='';count=0;continue
   }
   if(!versions)return note
   if(line==='No previous managed hardware snapshot.'){count++;continue}
   if(/^> #### Previous (hardware|allocations|costs)$/.test(line)){group=line;continue}
   if(!group||!/^> \|.*\|[ \t]*$/.test(line))return note
   count++
 }
 if(!versions||!count||versions+1!==Number(scalar(fm[1],'build_version')))return note
 const prefix=lines.slice(0,start).join(nl).replace(/(?:\r?\n)+$/,'')
 const body=prefix+nl+(end<lines.length?nl+lines.slice(end).join(nl):'')
 return body.replace(/^build_version: [1-9]\d*\r?\n/m,'')
}
async function versionBuild(ctx,id,before,input,cookie){
 const report=input.hardwareReport,meta=front(before)?.[1]||''
 if(!report?.keys||!(report.keys.system_serial||report.keys.chassis_serial))throw Error('Verify the machine serial first')
 if(!['preview','save'].includes(input.versionAction))throw Error('Preview the update first')
 if(!Array.isArray(input.parts)||input.parts.length>100)throw Error('Check selected parts')
 if(/^current:[ \t]*false\b/im.test(meta))throw Error('Archived build. Restore before updating.')
 const crlf=before.includes('\r\n'),nl=crlf?'\r\n':'\n'
 const label=scalar(meta,'title')||id
 let after=withHardware(before,report)
 const stamp=String(report.rows.find(x=>x[0]==='Scan')?.[1]||'').split(' ')[0]
 if(!/^\d{4}-\d\d-\d\dT[0-9:.]+Z$/.test(stamp))throw Error('Scan timestamp missing')
 const overview=[label,'Update current snapshot · HedgeDoc keeps revision history','Serial '+(report.keys.system_serial||report.keys.chassis_serial),'Scan '+stamp]
 const missing=report.rows.filter(r=>r[0]==='Unavailable')
 if(missing.length)overview.push('Partial scan. '+missing.map(r=>r[1]).join(' · '))
 const trimmed=withoutInlineHistory(after)
 if(trimmed!==after)overview.push('Remove old SpecDoc history block and build_version. HedgeDoc retains revisions.')
 else if(after.includes('## Discovery version history'))overview.push('History block has unexpected content. Left untouched for manual review.')
 after=trimmed
 const fmt=n=>(n/100).toFixed(2)
 if(input.parts.length){
   if(scalar(meta,'currency')!=='GBP')throw Error('Only GBP builds can update allocations')
   const old=allocation(before),current=new Map(old.map(p=>[p.id,p]))
   if(current.size!==old.length)throw Error('Duplicate allocation in existing build')
   const table=section(before,'Allocated Inventory').body.trim()
   const lines=table.split(/\r?\n/)
   if(!/^\|\s*Inventory ID\s*\|/.test(lines[0])||!/^\|[-: |]+\|$/.test(lines[1])||lines.length!==old.length+2)throw Error('Review the existing allocation table in HedgeDoc')
   const add=[],seen=new Set()
   let sum=0,unknown=false
   for(const p of old){
     if(!Number.isSafeInteger(p.qty)||p.qty<1)throw Error('Invalid existing allocation')
     if(/^unknown$/i.test(p.cost))unknown=true
     else sum+=money(p.cost)*p.qty
   }
   overview.push('Retain all '+old.length+' existing allocation rows.')
   for(const p of input.parts){
     if(!/^HP-\d+$/.test(p.id)||seen.has(p.id)||!Number.isSafeInteger(p.qty)||p.qty<1)throw Error('Check part ID and quantity')
     seen.add(p.id)
     const prev=current.get(p.id)
     if(prev){
       if(prev.qty!==p.qty)throw Error('Use Edit Build to change the existing quantity of '+p.id)
       overview.push('Already allocated · '+p.id+' × '+prev.qty)
     }else add.push(p)
   }
   if(add.length){
     let stock,used
     if(input.versionAction==='preview'&&Array.isArray(input.scanStock)){
       stock={items:input.scanStock}
       used=new Map()
     }else{
       const cat=await catalog(ctx,new Set())
       stock=await inventory.load(ctx,cat.owned)
       used=cat.used
       if(stock.failed)throw Error('Incomplete inventory. Retry after refreshing.')
     }
     const rows=[]
     for(const p of add){
       const matches=stock.items.filter(x=>x.inventoryId===p.id)
       if(matches.length!==1)throw Error('Missing or ambiguous inventory '+p.id)
       const x=matches[0]
       if(x.quantity==null||p.qty>x.quantity-(used.get(p.id)||0))throw Error('Insufficient stock for '+p.id)
       const amount=x.currency==='GBP'&&x.unitCost!=null?money(x.unitCost):null
       if(amount===null)unknown=true
       else sum+=amount*p.qty
       const cost=amount===null?'Unknown':fmt(amount)
       rows.push('| '+p.id+' | '+clean(x.product)+' | '+p.qty+' | '+cost+' | Reserved |')
       overview.push('Add '+p.id+' × '+p.qty+' · '+clean(x.product)+' · '+(amount===null?'Unknown cost':'£'+cost+' each'))
     }
     const labour=section(before,'Labour').body.trim().split(/\r?\n/)
     if(labour.length<2)throw Error('Review labour table')
     let work=0
     for(const line of labour.slice(2).filter(l=>l.trim())){
       const cells=line.split('|').slice(1,-1)
       if(cells.length!==5)throw Error('Review existing labour rows')
       work+=money(cells[4].trim())
     }
     const profit=overheadRate(scalar(meta,'overhead_percent'))
     const overhead=overheadCost(sum+work,profit)
     const price=n=>unknown?'Unknown':fmt(n)
     const summary=section(before,'Cost Summary').body.trim()
     let updated=summary
     for(const [key,value] of [['Parts',price(sum)],['Labour',fmt(work)],['Cost to date',price(sum+work)],['Overhead',price(overhead)],['Target sale price',price(sum+work+overhead)]]){
       const re=new RegExp('^(\\|[ \\t]*'+key+(key==='Overhead'?'(?: \\([^|\\r\\n]*\\))?':'')+'[ \\t]*\\|)[^|\\r\\n]*\\|[ \\t]*$','gm')
       if((updated.match(re)||[]).length!==1)throw Error('Review '+key+' in Cost Summary')
       updated=updated.replace(re,(_,prefix)=>prefix+' '+value+' |')
     }
     after=section(after,'Allocated Inventory').replace(table+'\n'+rows.join('\n'))
     after=section(after,'Cost Summary').replace(updated)
     overview.push('Parts GBP '+price(sum)+' · Labour GBP '+fmt(work)+' · Target GBP '+price(sum+work+overhead))
   }else overview.push('No new reservations. Costs unchanged.')
 }else overview.push('Hardware only. Inventory and costs unchanged.')
 const double='# '+id.toUpperCase()+' - '+label
 if(label.startsWith(id.toUpperCase()+' - ')&&after.split(/\r?\n/).includes(double)){
   after=after.replace(nl+double+nl,()=>nl+'# '+label+nl)
   overview.push('Remove repeated build ID in heading.')
 }
 if(crlf)after=after.replace(/\r?\n/g,'\r\n')
 const token=revision(after)
 if(input.versionAction==='preview')return {preview:overview.join('\n'),token}
 if(input.confirmToken!==token)throw Error('The proposed update changed. Preview again.')
 await commitHardware(ctx,id,before,after,cookie)
 return {id,url:ctx.HD2_URL+'/n/'+encodeURIComponent(id)}
}

async function attachHardware(ctx,id,before,input,cookie){
 if(!input.hardwareReport?.keys?.system_serial&&!input.hardwareReport?.keys?.chassis_serial)throw Error('Verified machine serial required')
 const after=withHardware(before,input.hardwareReport)
 return commitHardware(ctx,id,before,after,cookie)
}
async function commitHardware(ctx,id,before,after,cookie){
 if(after===before)return {id}
 if(await readBuild(ctx,id)!==before)throw Error('Build changed. Scan again.')
 let start=0,end=0
 while(start<before.length&&before[start]===after[start])start++
 while(end<Math.min(before.length,after.length)-start&&before[before.length-end-1]===after[after.length-end-1])end++
 await require('./task-realtime').writeRealtime({base:ctx.HD2_URL,noteId:id,cookie,before,after,
   edits:[{index:start,remove:before.length-start-end,insert:after.slice(start,after.length-end)}],verify:()=>readBuild(ctx,id)})
 return {id}
}

async function create(ctx,input){if(busy)throw Error('Another build is being created');busy=true;try{
 const name=clean(input.name),os=clean(input.os);if(!name||!os||name.length>120||os.length>120)throw Error('Build name and OS required');const rate=money(input.rate),profit=overheadRate(input.profit)
 const c=await catalog(ctx,new Set(input.specs||[])),inv=await inventory.load(ctx,c.owned);if(inv.failed)throw Error('Inventory read incomplete');if(!Array.isArray(input.parts)||!input.parts.length||input.parts.length>100)throw Error('Select parts');const seen=new Set(),rows=[];let total=0,unknown=false
 for(const p of input.parts){const id=String(p.id),qty=Number(p.qty),matches=inv.items.filter(x=>x.inventoryId===id);if(seen.has(id)||matches.length!==1||!Number.isSafeInteger(qty)||qty<1)throw Error('Invalid or duplicate part '+id);seen.add(id);const x=matches[0];if(x.quantity==null||qty>x.quantity-(c.used.get(id)||0))throw Error('Insufficient stock '+id);const cost=x.unitCost==null||x.currency!=='GBP'?null:money(x.unitCost);if(cost==null)unknown=true;else total+=cost*qty;rows.push(`| ${id} | ${clean(x.product)} | ${qty} | ${cost==null?'Unknown':(cost/100).toFixed(2)} | Reserved |`)}
 const selected=[...new Set(input.specs||[])].map(id=>{const s=c.specs.find(x=>x.id===id);if(!s)throw Error('Invalid specification');return s});const id='build-'+crypto.randomBytes(8).toString('hex');const title=id.toUpperCase()+' - '+name;const fmt=n=>(n/100).toFixed(2)
 const content=`---\ntype: document\nokf_type: Concept\ntitle: ${JSON.stringify(title)}\ntags: [build, task, hardware, llm]\nstatus: draft\nsources: []\nnamespace: "builds/${id}"\nbuild_id: "${id}"\nbuild_status: planning\ncurrency: GBP\nlabour_rate: ${fmt(rate)}\noverhead_percent: ${fmt(profit)}\n---\n\n# ${title}\n\n## Allocated Inventory\n\n| Inventory ID | Component | Qty | Unit cost GBP | Status |\n|---|---|---:|---:|---|\n${rows.join('\n')}\n\n## Operating System\n\nPlanned: ${os}\n\n## Software Deployed\n\n${selected.map(s=>`### ${clean(s.title)}\n\nRepository: ${clean(s.repo)}\n\nSource: ${s.url}\n\nDeployment: Pending\n\n${s.body}`).join('\n\n')}\n\n## Assembly Tasks\n\n- [ ] Verify allocated parts\n- [ ] Check hardware compatibility\n- [ ] Assemble computer\n- [ ] Verify POST\n- [ ] Test cooling and stability\n\n## Deployment Tasks\n\n- [ ] Install operating system\n- [ ] Install GPU drivers if required\n${selected.map(s=>'- [ ] Deploy '+clean(s.repo||s.title)).join('\n')}\n- [ ] Validate services\n\n## LLM Benchmarks\n\n| Metric | Result |\n|---|---|\n| Model | Pending |\n| Quantisation | Pending |\n| Context size | Pending |\n| GPU / VRAM | Pending |\n| Prefill tokens/s | Pending |\n| Generation tokens/s | Pending |\n| Time to first token | Pending |\n\n## Issues\n\n## Labour\n\n| Date | Activity | Hours | Rate | Cost |\n|---|---|---:|---:|---:|\n\n## Cost Summary\n\n| Item | GBP |\n|---|---:|\n| Parts | ${unknown?'Unknown':fmt(total)} |\n| Labour | 0.00 |\n| Cost to date | ${unknown?'Unknown':fmt(total)} |\n| Overhead (${fmt(profit)}%) | ${unknown?'Unknown':fmt(overheadCost(total,profit))} |\n| Target sale price | ${unknown?'Unknown':fmt(total+overheadCost(total,profit))} |\n`
 const buildText=input.hardwareReport?withHardware(content,input.hardwareReport):content
 await ctx.write('POST','/api/v2/notes/'+id,'# Private build draft','text/markdown');await ctx.write('PUT','/api/v2/notes/'+id+'/metadata/permissions/visibility',JSON.stringify({newPubliclyVisible:false}),'application/json');const check=await ctx.hdFetchJson('/api/v2/notes/'+id);if(check?.metadata?.permissions?.publiclyVisible!==false)throw Error('Private visibility not confirmed; blank draft left: '+id);await ctx.write('PUT','/api/v2/notes/'+id,buildText,'text/markdown');return {id,url:ctx.HD2_URL+'/n/'+id}
 }finally{busy=false}}
module.exports={load,create}
function nvmeSnapshot(text){
 const section=text.split('<!-- specdoc-hardware-start -->')[1]?.split('<!-- specdoc-hardware-end -->')
 if(!section||section.length!==2)return []
 const rows=section[0].split(/\r?\n/).filter(s=>s.startsWith('|')).map(s=>s.split('|').slice(1,3).map(x=>x.trim().replace(/\\([_*])/g,'$1')))
 const field=k=>rows.find(([key])=>key===k)?.[1]||''
 const time=field('Scan').split(' · ')[0]
 if(!Number.isFinite(Date.parse(time)))return []
 const drives=new Map()
 for(const [key,value] of rows){
  if(!['Storage','SMART','NVMe PCIe link','Sequential storage test','Random read test'].includes(key)||!value)continue
  const [path,model,serial,...extra]=value.split(' · ')
  const match=/^(\/dev\/(?:nvme\d+|sd[a-z]+))(n\d+)?$/.exec(path)
  if(!match)continue
  const dev=match[1]
  if(!drives.has(dev))drives.set(dev,{time,dev})
  const d=drives.get(dev)
  if((key==='SMART'||key==='Storage')&&model&&serial){
   if(d.serial&&d.serial.toUpperCase()!==serial.toUpperCase())d.conflict=true
   if(!d.serial||key==='SMART'){d.model=model;d.serial=serial}
   const bytes=extra.find(x=>/^\d+ bytes$/.test(x))
   if(bytes)d.gb=Math.round(parseInt(bytes,10)/1e9)
   if(key==='SMART'){
    d.smart=extra.at(-1)
    for(const [label,name] of [['Used %','wear'],['Critical warning','warning'],['Media errors','errors']]){
     const s=field(path+' '+label)
     if(/^\d+$/.test(s))d[name]=Number(s)
    }
   }
  }
  if(key==='NVMe PCIe link'){
   const m=value.match(/Current ([\d.]+) GT\/s per lane · [×x](\d+)/)
   if(m&&[2.5,5,8,16,32].includes(+m[1])&&[1,2,4,8,16].includes(+m[2]))d.link=Math.round(+m[1]*+m[2]*125*(+m[1]<8?0.8:128/130))
  }
  const speeds=value.match(/256 MiB · 1 MiB direct I\/O · read ([\d.]+) MB\/s · write ([\d.]+) MB\/s/)
  if(key==='Sequential storage test'&&speeds){d.read=+speeds[1];d.write=+speeds[2];d.path=path}
  const io=value.match(/4 KiB QD1 · (\d+) IOPS/)
  if(key==='Random read test'&&io&&path===d.path)d.iops=+io[1]
 }
 return [...drives.values()]
}
async function nvmeInventory(ctx){
 const data=await load({...ctx,skipSpecs:true,discoveryIdentity:true,nvmeCompare:true})
 const key=s=>String(s||'').trim().toUpperCase()
 const norm=s=>key(s).replace(/[^A-Z0-9]/g,'')
 const scans=data.builds.flatMap(b=>(b.drives||[]).map(d=>({...d,build:b.id}))).sort((a,b)=>Date.parse(b.time)-Date.parse(a.time))
 const rows=[]
 for(const x of data.items){
  const name=[x.product,x.model,x.partNumber,x.manufacturerModel,x.interface].filter(Boolean).join(' ')
  const serial=key(x.serialNumber)
  const valid=/^[A-Z0-9][A-Z0-9._-]{3,95}$/.test(serial)&&!/^(UNKNOWN|NONE|DEFAULT|0+|F+|NOTAVAILABLE|1234567890?)$/.test(serial)
  const hits=valid?scans.filter(d=>key(d.serial)===serial):[]
  if(!/storage|ssd|disk|nvme|drive/i.test(x.category+' '+name))continue
  const sata=/\bsata\b|\b(?:850|860|870)\s*(?:evo|pro|qvo)\b|CT240M500/i.test(name)||hits[0]?.dev?.startsWith('/dev/sd')
  const likely=sata||/nvme|pcie|pci express|\b(?:PC711|SN720|PM961)\b|MZVL|KXG50ZNV/i.test(name)
  if(!hits.length&&!likely&&(!/storage|ssd|disk|drive/i.test(x.category)||/\b(hdd|sas|usb|850|860|870)\b/i.test(name)))continue
  const bus=sata?'SATA':likely||hits.length?'NVMe':'Check interface'
  const d=hits[0]
  const match=d&&((sata&&smartMatch(x,d.model))||norm(name).includes(norm(d.model))||key(d.model).split(/\s+/).some(t=>/\d/.test(t)&&norm(t).length>=5&&!/^\d+(GB|TB)$/.test(t)&&norm(name).includes(norm(t)))||[x.model,x.manufacturerModel,x.partNumber].some(m=>norm(m).length>=5&&norm(d.model).includes(norm(m))))
  const duplicate=valid&&data.items.filter(y=>key(y.serialNumber)===serial).length>1
  const problem=!likely&&!hits.length?'Confirm drive interface':!valid?'Check serial':duplicate?'Duplicate serial':!d?'No matching drive scan':d.conflict||!match?'Check model and serial':''
  const cap=name.match(/\b(\d+(?:\.\d+)?)\s*(GB|TB)\b/i)
  const gb=cap?Number(cap[1])*(cap[2].toUpperCase()==='TB'?1000:1):undefined
  const issue=problem||gb&&d.gb&&Math.abs(gb-d.gb)>gb*.05&&'Check capacity'||''
  const titleOf=b=>b.title+(b.current?'':' (archived)')
  const allocations=data.builds.filter(b=>b.reserved?.includes(x.inventoryId)).map(titleOf)
  const scanned=!issue&&data.builds.find(b=>b.id===d.build)
  rows.push({bus,allocations,scanTitle:scanned?titleOf(scanned):'',id:x.inventoryId,product:x.product,serial,available:x.available,model:x.manufacturerModel||x.model||x.partNumber||x.product,gb,issue,...(!issue?d:{})})
  const saved=x.nvmePerf
  const row=rows.at(-1)
  if(row.read)row.benchTime=row.time
  row.alias=x.alias;row.rev=x.revision
  if(saved&&key(saved.serial)===serial&&valid&&!duplicate&&smartMatch(x,saved.model)&&!['Check capacity','Check model and serial'].includes(issue)){
   if(saved.gpuSecs>0&&saved.gpuBytes>0)for(const k of ['gpuName','gpuSource','gpuTime','gpuKey','gpuSample','gpuSecs','gpuBytes'])row[k]=saved[k]
   if(Date.parse(saved.time)>(Date.parse(row.time)||0)){
    for(const k of ['time','wear','warning','errors','smart','model'])row[k]=saved[k]
    row.issue=''
   }
   if(saved.read>0&&saved.write>0&&(!row.read||Date.parse(saved.benchTime)>Date.parse(d?.time))){
    for(const k of ['read','write','iops','benchTime'])row[k]=saved[k]
   }
  }

 }
 return {rows,failed:data.failed,builds:data.builds.filter(b=>b.current&&b.drives).map(b=>({id:b.id,title:b.title,reserved:b.reserved,ip:b.scanIP,links:b.drives.filter(d=>d.link).map(d=>({dev:d.dev,link:d.link}))}))}
}
module.exports.nvmeInventory=nvmeInventory
function gpuHistory(s){
 const out=[]
 for(const match of s.matchAll(/<!-- specdoc-(stress|gpu-run)-start -->([\s\S]*?)<!-- specdoc-\1-end -->/g)){
  const fields=new Map()
  for(const line of match[2].split(/\r?\n/)){
   const row=line.split('|')
   if(row.length===4&&row[0]===''&&row[3]==='')fields.set(row[1].trim(),row[2].trim())
  }
  const get=k=>fields.get(k)||''
  const number=k=>/^\d+(?:\.\d+)?$/.test(get(k))?Number(get(k)):null
  const gpu=[],serial=[],uuid=[],peak=[]
  for(const [key,val] of fields){
   if(!/^GPU \d+$/.test(key))continue
   gpu.push(val.split(' · ')[0])
   if(get(key+' serial'))serial.push(get(key+' serial'))
   if(get(key+' UUID'))uuid.push(get(key+' UUID'))
   const temp=val.match(/peak (\d+(?:\.\d+)?) °C/)
   if(temp)peak.push(Number(temp[1]))
  }
  const tasks={},times={}
  for(const name of ['Invitation','Essay']){
   const status=get(name+' status'),words=number(name+' words'),seconds=number(name+' duration (s)')
   const ok=status==='Complete'&&words>0&&seconds>0&&(name!=='Essay'||words===500)&&['','stop','unreported'].includes(get(name+' finish'))
   if(ok&&number('Completed requests')>0)times[name]=seconds
   tasks[name]=ok?seconds+' s':status==='Complete'?'Check result':status||'—'
  }
  const estimated=get('Mean decode tokens/s (includes estimates)')
  out.push({id:get('Run ID'),date:get('Started UTC'),model:get('Model'),work:get('Workload'),elapsed:number('Sustained seconds'),
   gpu:[...new Set(gpu)].join(' + '),devices:gpu.length,serial:[...new Set(serial)],uuid,
   decode:estimated?'≈'+estimated:get('Mean decode tokens/s'),first:number('First output including connection (s)'),ttft:number('Median first token (s)'),
   peak:peak.length?Math.max(...peak):null,limit:get('Essay limit'),tasks,times})
 }
 return out
}
module.exports.gpuHistory=gpuHistory
function advertHistory(s){
 const facts=listingFacts(s)
 const hw=s.split('<!-- specdoc-hardware-start -->')[1]?.split('<!-- specdoc-hardware-end -->')[0]||''
 const ids=[...hw.matchAll(/^\| NVIDIA \| [^·\r\n]+ · ([^·|\r\n]+) · (GPU-[\da-f-]+)/gmi)]
 const matchName=v=>String(v).toLowerCase().replace(/^nvidia\s+/,'').split(/[- ]pcie/i)[0].trim()
 const runs=gpuHistory(s).sort((a,b)=>(Date.parse(b.date)||0)-(Date.parse(a.date)||0))
 const choices=runs.map(x=>{
  const name=matchName(x.gpu)
  const match=!!name&&!!facts.gpu&&name===matchName(facts.gpu)&&(!ids.length||(
   x.devices===ids.length&&x.uuid.every(u=>ids.some(i=>i[2]===u))&&x.serial.every(n=>ids.some(i=>i[1].trim()===n))))
  const verified=match&&ids.length>0&&new Set(x.uuid).size===ids.length&&ids.every(i=>x.uuid.includes(i[2]))
  const status=verified?'Scan match':match?'Check GPU identity':'Different or unverified GPU'
  const card=/^tesla (k80|m60|p100|v100|p40|p4|t4)$/.test(name)?'Tesla '+name.slice(6).toUpperCase():''
  const size=x.model.match(/^gemma[- ]?4[: -](\d{1,3})b\b/i)?.[1]
  const config=[card,size?'Gemma 4 '+size+'B':''].filter(Boolean).join(' with ')
  const usable=Object.keys(x.times).length>0&&!!x.gpu
  const warning=usable?status:'No eligible writing sample'
  return {model:x.model,label:[x.date,x.gpu,x.model,warning].filter(Boolean).join(' · '),times:usable?x.times:{},
   verified,config,usable,first:x.first,follow:x.ttft}
 })
 const chosen=choices[0]?.verified&&choices[0].usable?choices[0]:null
 return {...facts,times:chosen?.times||{},choices}
}

async function benchTargets(ctx){
 const list=await catalog({...ctx,nvmeCompare:true,discoveryIdentity:true,wantHistory:true},new Set())
 return list.builds.filter(b=>b.current&&b.scanRevision).map(b=>({id:b.id,ip:b.scanIP,title:b.title,rev:b.scanRevision,history:b.history||[],historyOnly:!['192.168.1.169','192.168.1.185'].includes(b.scanIP)})).filter(b=>!b.historyOnly||b.history.length)
}
function benchmarkText(s,r){
 const start='<!-- specdoc-stress-start -->',end='<!-- specdoc-stress-end -->'
 const a=s.indexOf(start),b=s.indexOf(end)
 if((a<0)!==(b<0)||b<a||a!==s.lastIndexOf(start)||b!==s.lastIndexOf(end))throw Error('Check benchmark markers')
 const nl=s.includes('\r\n')?'\r\n':'\n'
 const m=r.metrics
 const entries=[['Started UTC',r.started],['Target',r.ip+' port '+r.port],['Model',r.model],['Model mount',r.mount],['Workload','One stream, '+r.tokens+' tokens maximum per request'],['Sustained seconds',r.elapsed],['First output including connection (s)',r.first],['Completed requests',m.requests],['Generated tokens',m.tokens],['Mean prefill tokens/s',m.prefill],['Mean decode tokens/s'+(m.estimated?' (includes estimates)':''),m.decode],['Median first token (s)',m.ttft],['P95 first token (s)',m.p95],['P95 request (s)',m.latency]]
 for(const t of r.writing||[]){
  if(!['Invitation','Essay'].includes(t.name))throw Error('Invalid task')
  entries.push([t.name+' prompt',t.prompt],[t.name+' status',t.status],[t.name+' finish',t.finish||'unreported'],[t.name+' limit',t.cap],[t.name+' generated tokens',t.generated??'unknown'],[t.name+' words',t.truncated?'unknown':t.words],[t.name+' duration (s)',t.duration])
 }
 if(r.id)entries.push(['Run ID',r.id])
 for(const g of r.gpus){
  if(g.serial)entries.push(['GPU '+g.index+' serial',g.serial])
  if(g.uuid)entries.push(['GPU '+g.index+' UUID',g.uuid])
  if(g.total)entries.push(['GPU '+g.index+' memory MiB',g.total])
 }
 for(const g of r.gpus)entries.push(['GPU '+g.index,g.name+' · peak '+g.peaktemp+' °C · '+(g.peakused??'—')+' MiB · '+(g.peakpower??'—')+' W'])
 for(const d of r.disks)entries.push([d.bus+' '+d.device,d.model+' · '+(d.read?d.read+' MB/s read · '+d.write+' MB/s write · '+(d.iops??'—')+' random read IOPS':d.error||'No disk test')])
 for(const warning of r.warnings)entries.push(['Note',warning])
 const block=[start,'### llama.cpp stress test','','| Metric | Result |','|---|---|',...entries.map(([k,v])=>'| '+clean(k)+' | '+clean(v??'—').slice(0,220)+' |'),end].join(nl)
 if(a>=0){
  const prior=s.slice(a,b+end.length)
  if(block===prior)return s
  const existing=gpuHistory(s)
  if(r.id&&existing.some(x=>x.id===r.id&&x.model===r.model&&x.date===r.started))return s
  const previous=prior.replace(start,'<!-- specdoc-gpu-run-start -->').replace(end,'<!-- specdoc-gpu-run-end -->')
    .replace('### llama.cpp stress test',()=> '### Previous benchmark · '+clean(existing[0]?.date||'Date unavailable')+' · '+clean(existing[0]?.gpu||'GPU unavailable'))
  return s.slice(0,a)+block+nl+nl+previous+s.slice(b+end.length)
 }
 const header=/^## LLM Benchmarks[ \t]*\r?\n/m.exec(s)
 if(!header)return s.trimEnd()+nl+nl+'## LLM Benchmarks'+nl+nl+block+nl
 const pos=header.index+header[0].length
 const tail=s.slice(pos)
 const placeholder=/^\s*\| Metric \| Result \|\r?\n\|---\|---\|\r?\n(?:\| [^|\r\n]+ \| Pending \|\r?\n)+(?=\s*(?:## |$))/.exec(tail)
 return s.slice(0,pos)+nl+block+nl+nl+tail.slice(placeholder?.[0].length||0)
}
async function saveStress(ctx,input,cookie){
 if(busy)throw Error('Another build edit is running.')
 busy=true
 try{
  const {id,rev,run:r}=input
  if(!r||r.state!=='complete'||r.build!==id||!(r.metrics?.requests>0))throw Error('Complete a benchmark first.')
  const target=(await benchTargets(ctx)).find(b=>!b.historyOnly&&b.id===id&&b.ip===r.ip&&b.rev===rev)
  if(!target)throw Error('Build changed or IP mismatch. Recheck the build before testing.')
  const before=await readBuild(ctx,id)
  if(revision(before)!==rev)throw Error('Build changed during save.')
  await commitHardware(ctx,id,before,benchmarkText(before,r),cookie)
  return {ok:true}
 }finally{busy=false}
}
module.exports.stress={benchTargets,benchmarkText,saveStress}
function listingFacts(s){
 const rows=kind=>{
  const start='<!-- specdoc-'+kind+'-start -->',end='<!-- specdoc-'+kind+'-end -->'
  const parts=s.split(start)
  if(parts.length!==2||!parts[1].includes(end))return []
  return parts[1].split(end)[0].split(/\r?\n/).map(l=>l.split('|').map(x=>x.trim())).filter(x=>x.length===4&&!x[0]&&!x[3])
 }
 const hw=rows('hardware'),bench=rows('stress')
 const get=(r,k)=>r.find(x=>x[1]===k)?.[2]||''
 const pick=(key,re)=>get(hw,key).match(re)?.[1]||''
 const system=pick('System',/^(HP (?:EliteDesk |ProDesk )?\d{3,4} G\d{1,2}(?: MT| SFF| Mini)?)\b/i)
 const cpu=pick('CPU',/\b(i[3579]-\d{4,5}[A-Z]{0,2})\b/i)
 const memory=pick('Memory',/^(\d{1,4}(?:\.\d{1,2})?) Gi?B\b/)
 const os=pick('Operating system',/^(Ubuntu(?: \d{2}\.\d{2}(?:\.\d+)?(?: LTS)?)?)\b/)
 const gpuRe=/\b(Tesla (?:K80|M60|P100|V100|P40|P4|T4)|(?:GeForce )?RTX \d{4}(?: Ti)?)\b/i
 const gpu=pick('NVIDIA',gpuRe)||hw.filter(x=>x[1]==='Graphics').map(x=>x[2].match(gpuRe)?.[1]).find(Boolean)||''
 const disks=new Map()
 for(const [,k,v] of hw){
  if(!['Storage','SMART'].includes(k))continue
  const id=v.match(/^\/dev\/(sd[a-z]+|nvme\d+)(?:n\d+)?\s/)?.[1]
  const bytes=v.match(/\b(\d{9,15}) bytes\b/)?.[1]
  if(!id||!bytes)continue
  const gb=Math.round(+bytes/1e9)
  const type=id.startsWith('nvme')?'NVMe SSD':/\bSSD\b/i.test(v)?'SATA SSD':'drive'
  if(!disks.has(id)||type!=='drive')disks.set(id,gb+' GB '+type)
 }
 const metric=k=>get(bench,k),num=k=>/^\d{1,6}(?:\.\d+)?$/.test(metric(k))?Number(metric(k)):0
 const testedGpu=metric('GPU 0').match(gpuRe)?.[1]
 const tested=num('Completed requests')>0&&(!testedGpu||!gpu||testedGpu.toLowerCase()===gpu.toLowerCase())
 const model=metric('Model').match(/^gemma[- ]?4[: -](\d{1,3})b\b/i)
 // Only public component descriptions cross into the advert.
 const block=title=>s.split(/^##[ \t]+/m).slice(1).filter(x=>x.split(/\r?\n/,1)[0].trim()===title)
 const moneyRows=block('Cost Summary').flatMap(x=>x.split(/\r?\n/).filter(l=>/^\|\s*Target sale price\s*\|/i.test(l)))
 const currency=scalar(front(s)?.[1]||'','currency')
 const amount=moneyRows.length===1&&(!currency||currency==='GBP')&&!/^\|\s*Item\s*\|\s*(?:USD|EUR|CAD|AUD)\b/im.test(block('Cost Summary').join('\n'))?
  moneyRows[0].match(/^\|\s*Target sale price\s*\|\s*(?:£|GBP)?\s*(\d{1,7}|\d{1,3}(?:,\d{3}){1,2})(?:\.(\d\d?))?\s*\|\s*$/i):null
 const target=amount?Number(amount[1].replace(/,/g,'')+'.'+(amount[2]||'0')):0
 const price=target>0&&target<10000000?target.toFixed(2):''
 const products=[]
 for(const title of ['Allocated Inventory','Bill of Materials']){
  for(const table of block(title)){
   let col=-1,state=-1
   for(const line of table.split(/\r?\n/)){
    if(!line.startsWith('|')){col=-1;continue}
    const cells=line.split('|').slice(1,-1).map(v=>v.trim())
    const header=cells.findIndex(v=>/^(component|product|part|item|description)$/i.test(v))
    if(header>=0){col=header;state=cells.findIndex(v=>/^status$/i.test(v));continue}
    if(col<0||!cells[col]||/^[-:]+$/.test(cells[col])||/\b(required|pending|ordered|removed|optional|returned|cancelled|excluded|not installed)\b/i.test(cells.join(' ')))continue
    if(state>=0&&!/^(reserved|installed|allocated|in use|fitted|included|used|available)$/i.test(cells[state]||''))continue
    products.push(cells[col].replace(/\]\([^)]*\)/g,']'))
   }
  }
 }
 const find=re=>products.map(x=>x.match(re)?.[1]).find(Boolean)||''
 const parts={
  system:find(/\b(HP (?:EliteDesk |ProDesk )?\d{3,4} G\d{1,2}(?: MT| SFF| Mini)?)\b/i),
  cpu:find(/\b(i[3579]-\d{4,5}[A-Z]{0,2})\b/i),
  memory:products.some(x=>/\b(?:RAM|DDR[345]|DIMM)\b/i.test(x)),
  ssd:products.some(x=>/\b(?:SSD|NVMe)\b/i.test(x)&&!/(adapter|enclosure|cable)/i.test(x)),
  psu:find(/\b(\d{3,4})\s*W(?:att)?\b(?=.*(?:PSU|power supply))/i)||find(/(?:PSU|power supply).*?\b(\d{3,4})\s*W(?:att)?\b/i),
  wifi:products.some(x=>/\bwi[ -]?fi\b/i.test(x)),
  gpu:find(gpuRe)
 }
 const times={}
 for(const key of ['Invitation','Essay']){
  const words=num(key+' words')
  if(tested&&metric(key+' status')==='Complete'&&words>0&&(key!=='Essay'||words===500))times[key]=num(key+' duration (s)')
 }
 return {parts,times,system,cpu,memory,os,gpu,disks:[...disks.values()],price,planning:scalar(front(s)?.[1]||'','build_status')==='planning',
 tested,model:tested&&model?'Gemma 4 '+model[1]+'B':'',first:tested?num('First output including connection (s)'):0,follow:tested&&num('Completed requests')>1?num('Median first token (s)'):0}
}
function marketingSettings(input={}){
 const out={audience:'home',tone:'friendly',accessories:'',warranty:'',subscription:false,...input}
 if(Object.keys(out).length!==5||!['home','student','business','retirement'].includes(out.audience)||!['friendly','professional','premium'].includes(out.tone)||typeof out.subscription!=='boolean'||[out.warranty,out.accessories].some(x=>typeof x!=='string'||x.length>500||/[\x00-\x1f]/.test(x)))throw Error('Check marketing details')
 return out
}
function publicTiming(row){
 if(!row.verified||!row.usable)return ''
 const examples=[]
 for(const [key,label] of [['Invitation','an invitation'],['Essay','a 500-word essay']]){
  const t=row.times[key]
  if(t>0)examples.push(label+' in '+(t<0.1?'under 0.1':Number(t.toFixed(1)))+(Number(t.toFixed(1))===1?' second':' seconds'))
 }
 return examples.length?'With the AI already running, our test produced '+examples.join(' and ')+'.':''
}
async function suggestIntro(ctx,input){
 const {audience,tone}=marketingSettings(input.advertIntro)
 const s=await readBuild(ctx,input.id)
 if(input.revision!==revision(s)||/^current:[ \t]*false\b/im.test(front(s)[1]))throw Error('Build changed or archived. Reload first.')
 const base='http://192.168.1.169:8080/v1/'
 const request=async(path,options={})=>{
  const r=await fetch(base+path,{...options,redirect:'error',signal:AbortSignal.timeout(85000)})
  if(!r.ok)throw Error('Local AI HTTP '+r.status)
  return r.json()
 }
 const model=(await request('models')).data?.find(x=>/^gemma[- ]?4\b/i.test(x.id))?.id
 if(!model)throw Error('Gemma 4 unavailable on .169')
 const prompt='Write one short, natural British English opening paragraph for a Tech Revival upcycled desktop with local AI. Audience: '+audience+'. Tone: '+tone+'. Show one everyday task, such as drafting a reply. Under 45 words. No heading, pricing, hardware specs, numbers, guarantees, subscriptions, performance claims, delivery or terms. Return only plain advert text.'
 const r=await request('chat/completions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model,messages:[{role:'user',content:prompt}],max_tokens:180,stream:false,chat_template_kwargs:{enable_thinking:false}})})
 const c=r.choices?.[0],intro=c?.message?.content?.replace(/<think>[\s\S]*?<\/think>/gi,'').trim().replace(/\s+/g,' ')
 if(c?.finish_reason==='length'||!intro||intro.length>480||/[<>£$\d]|https?:|guarantee|warranty|subscription|free of charge/i.test(intro))throw Error('No usable suggestion. Try again.')
 return {intro}
}
function validateAdvert(x,readingHistory=false){
 const m=marketingSettings(x?.marketing)
 if(x?.mode==='service'&&(m.subscription||m.warranty||m.accessories))throw Error('Check service details')
 const limits={mode:8,title:240,description:8000,area:240,included:1200,price:16,discount:16,discountUnit:8,runChoice:1200,preview:12000}
 if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>k!=='marketing'&&!Object.hasOwn(limits,k)))throw Error('Invalid advert')
 for(const [k,n] of Object.entries(limits)){
  if(typeof x[k]!=='string'||x[k].length>n||/[\x00-\x08\x0B-\x1F]/.test(x[k]))throw Error('Check advert field '+k+' (maximum '+n+' characters)')
 }
 if(!['service','pc'].includes(x.mode)||!['percent','GBP'].includes(x.discountUnit)||!x.title.trim()||!x.description.trim()||!x.preview.startsWith(x.title.trim()+'\n\n'))throw Error('Check advert title and description')
 const base=x.price?money(x.price):0,amt=x.discount?money(x.discount):0
 const cut=x.discountUnit==='GBP'?amt:Math.round(base*amt/10000)
 if((x.price&&base<1)||(amt&&cut>=base)||(x.mode==='service'&&amt))throw Error('Check advert price and discount')
 const label=base?(x.mode==='pc'?'Price £':'Service fee £')+((base-cut)/100).toFixed(2):x.mode==='pc'?'Message for a price.':''
 const details=[x.description.trim(),m.subscription?'No monthly subscription is needed for the supplied local AI.':'',m.accessories?'Accessories included – '+m.accessories:'',m.warranty?'Warranty – '+m.warranty:'']
 const tail=[x.included.trim(),'Delivery and setup only'+(x.area.trim()?' in '+x.area.trim():'')+'. No collection.']
 const join=parts=>parts.filter(Boolean).join('\n\n')
 const expected=join([x.title.trim(),label,x.runChoice.trim(),...details,...tail])
 const legacy=readingHistory&&join([x.title.trim(),label,...details,x.runChoice.trim(),...tail])
 if(x.preview!==expected&&x.preview!==legacy)throw Error('Advert preview changed. Review before saving.')
 return {...Object.fromEntries(Object.keys(limits).map(k=>[k,x[k]])),marketing:m}
}
function advertRecord(s){
 const marks=s.match(/^<!-- specdoc-advert-v1 .*$/gm)||[]
 if(!marks.length)return {number:0}
 const m=/^<!-- specdoc-advert-v1 ([A-Za-z0-9+/=]+) -->$/.exec(marks.at(-1))
 if(!m)throw Error('Check saved advert metadata')
 const rec=JSON.parse(Buffer.from(m[1],'base64').toString('utf8'))
 if(rec.number!==marks.length)throw Error('Check advert revision history')
 return {number:rec.number,wasLive:!!rec.wasLive,draft:validateAdvert(rec.draft,true)}
}
async function writeAdvert(ctx,id,before,input,cookie){
 if(Object.keys(input).some(k=>!['id','revision','advert'].includes(k)))throw Error('Invalid advert request')
 const current=await module.exports.marketplace(ctx,id)
 if(current.buildRevision!==revision(before))throw Error('Build changed. Copy your draft and reload.')
 const draft=validateAdvert(input.advert)
 if(draft.mode==='pc'&&current.price&&draft.price!==current.price)throw Error('Build price changed. Copy your draft and reload.')
 if(draft.runChoice&&!current.choices.some(r=>r.verified&&r.usable&&(r.cardTiming||publicTiming(r))===draft.runChoice))throw Error('Choose a benchmark matching the scanned GPU.')
 const last=advertRecord(before)
 if(JSON.stringify(last.draft)===JSON.stringify(draft))return {id,revision:revision(before),number:last.number,unchanged:true}
 const number=last.number+1,nl=before.includes('\r\n')?'\r\n':'\n'
 const meta=Buffer.from(JSON.stringify({number,draft,wasLive:!!current.price})).toString('base64')
 const lines=draft.preview.split('\n').map(line=>'> '+line.replace(/[&<>\\`*_{}\[\]()#+.!|~$@=-]/g,c=>'&#'+c.charCodeAt(0)+';'))
 const after=before+['','','## Marketing advert · Rev '+number+' · '+new Date().toISOString(),'','<!-- specdoc-advert-v1 '+meta+' -->','',...lines,''].join(nl)
 await saveBuild(ctx,id,cookie,before,after)
 if(await readBuild(ctx,id)!==after)throw Error('Could not verify save. Check the build before retrying.')
 return {id,number,revision:revision(after)}
}
module.exports.listingFacts=listingFacts
module.exports.marketplace=async(ctx,id)=>{
 if(!/^[a-zA-Z0-9_-]{1,128}$/.test(id||''))throw Error('Invalid build')
 if(/^build-[a-f0-9]{16}$/.test(id)){
  const matches=(await ctx.hdFetchJson('/api/v2/me/notes')).filter(n=>ctx.primaryAlias(n)===id)
  const tags=matches.length===1?ctx.normalizeTags(matches[0].tags):[]
  if(!tags.includes('build')||tags.some(t=>['memex-wiki','memex-source-summary'].includes(t)))throw Error('Not an owned build')
 }
 const s=await readBuild(ctx,id)
 if(/^current:[ \t]*false\b/im.test(front(s)?.[1]||''))throw Error('Archived')
 const result={...advertHistory(s),buildId:id,buildRevision:revision(s),advertRecord:advertRecord(s)}
 // Keep the original timing available to resolve older saved choices.
 await require('./advert-models').attach(ctx,result)
 for(const row of result.choices){
  if(!row.verified||!row.usable)continue
  const timing=publicTiming(row)
  if(!timing)continue
  row.timing=timing
  const model=row.config.split(' with ').pop()
  const fallback=/^Gemma 4 \d+B$/.test(model)?'Tested with '+model+'.':''
  row.cardTiming=[timing,row.card||fallback].filter(Boolean).join(' ')
 }
 const currency=scalar(front(s)?.[1]||'','currency')
 if(!/^## Allocated Inventory[ \t]*\r?$/m.test(s)||currency&&currency!=='GBP')return result
 try{
   const d=await detail(ctx,id)
   if(d.revision!==revision(s))throw Error('Build changed')
   if(!d.parts.length)return result
   let cents=d.labourCents,missing=0
   const seen=new Set()
   for(const p of d.parts){
     if(!Number.isSafeInteger(p.qty)||p.qty<1||seen.has(p.id))throw Error('Invalid allocation')
     seen.add(p.id)
     const x=d.items.find(i=>i.inventoryId===p.id)
     if(x.currency!=='GBP'||x.unitCost==null||String(x.unitCost).trim()===''){missing++;continue}
     cents+=money(x.unitCost)*p.qty
   }
   const total=cents+overheadCost(cents,overheadRate(d.profit))
   if(!Number.isSafeInteger(total)||total>=1000000000)throw Error('Invalid subtotal')
   return {...result,price:total>0?(total/100).toFixed(2):'',livePrice:true,missingPrices:missing}
 }catch{
   return {...result,liveUnavailable:true}
 }
}


module.exports.nvmeSnapshot=nvmeSnapshot
function smartMatch(item,model){
 const norm=v=>String(v||'').toUpperCase().replace(/[^A-Z0-9]/g,'')
 const label=norm([item.product,item.model,item.manufacturerModel,item.partNumber].join(' '))
 const family=norm(model).match(/SAMSUNGSSD(?:850|860|870)(?:EVO|PRO|QVO)/)?.[0]
 if(family)return label.includes(family)
 return String(model).split(/\s+/).some(t=>norm(t).length>=5&&/\d/.test(t)&&!/^\d+(GB|TB)$/i.test(t)&&label.includes(norm(t)))||norm(model).length>=5&&label.includes(norm(model))||
 [item.model,item.manufacturerModel,item.partNumber].some(t=>norm(t).length>=5&&norm(model).includes(norm(t)))
}
async function saveDrive(ctx,input,cookie){
 if(busy)throw Error('Another build or stock operation is running.')
 busy=true
 try{
  const {alias,id,rev,reading:x}=input
  if(!/^[a-z0-9_-]{1,200}$/i.test(alias)||!/^HP-\d+$/.test(id)||!x||!/^[A-Z0-9][A-Z0-9._-]{3,95}$/.test(x.serial)||/^(UNKNOWN|NONE|DEFAULT|0+|F+|NOTAVAILABLE|1234567890?)$/.test(x.serial)||typeof x.model!=='string'||!/^[a-z0-9 ._()+:/-]{2,120}$/i.test(x.model))throw Error('Invalid drive identity')
  if(!['Passed','FAILED','Unknown'].includes(x.smart)||!(Math.abs(Date.now()-Date.parse(x.time))<900000)||new Date(x.time).toISOString()!==x.time)throw Error('Check SMART again')
  for(const k of ['wear','spare','temp','hours','warning','errors','unsafe','read','write','iops'])if(x[k]!=null&&(!Number.isFinite(x[k])||x[k]<0))throw Error('Invalid '+k)
  if(x.gpuSecs!=null){
   if(!Number.isFinite(x.gpuSecs)||x.gpuSecs<=0||!Number.isSafeInteger(x.gpuBytes)||x.gpuBytes<=0||!/^([a-f0-9]{64}|synthetic256)$/.test(x.gpuSample)||!/^[a-f0-9]{32}$/.test(x.gpuKey)||![x.gpuName,x.gpuSource].every(t=>typeof t==='string'&&/^[a-zA-Z0-9 ._()+-]{1,128}$/.test(t)))throw Error('Invalid VRAM measurement')
   x.gpuTime=x.time
  }else for(const k of ['gpuName','gpuSource','gpuTime','gpuKey','gpuSample','gpuSecs','gpuBytes'])delete x[k]
  if(x.read!=null||x.write!=null||x.iops!=null){
   if(!(x.read>0&&x.write>0))throw Error('Incomplete benchmark')
   x.benchTime=x.time
  }else delete x.benchTime
  const owned=await ctx.hdFetchJson('/api/v2/me/notes')
  const notes=owned.filter(n=>ctx.primaryAlias(n)===alias)
  const tags=notes.length===1?ctx.normalizeTags(notes[0].tags):[]
  if(notes.length!==1||/^build-/i.test(alias)||tags.some(t=>['build','spec','required','ordered','memex-wiki','memex-source-summary'].includes(t)))throw Error('Check note ownership and stock tags')
  const data=await inventory.load({...ctx,discoveryIdentity:true},owned)
  const hits=data.items.filter(y=>String(y.serialNumber||'').trim().toUpperCase()===x.serial)
  const item=hits[0]
  if(data.failed||hits.length!==1||item.alias!==alias||item.inventoryId!==id||data.items.filter(y=>y.inventoryId===id).length!==1||!smartMatch(item,x.model))throw Error('Check the inventory model, ID and unique serial before saving.')
  const read=async()=>{
   const raw=await ctx.hdFetchJson('/api/v2/notes/'+encodeURIComponent(alias))
   if(raw?.metadata?.permissions?.publiclyVisible!==false||typeof raw.content!=='string'||scalar(front(raw.content)?.[1]||'','build_id'))throw Error('A private stock note is required.')
   return raw.content
  }
  const before=await read()
  if(revision(before)!==rev||item.revision!==rev)throw Error('Inventory changed. Refresh and check again.')
  const edit=inventory.perfEdit(before,x)
  const after=before.slice(0,edit.index)+edit.insert+before.slice(edit.index+edit.remove)
  await (ctx.writeRealtime||require('./task-realtime').writeRealtime)({base:ctx.HD2_URL,noteId:alias,cookie,before,after,edits:[edit],verify:read})
  return {ok:true,id}
 }finally{busy=false}
}
module.exports.saveDrive=saveDrive



function section(s,name){const re=new RegExp('^## '+name+'[ \\t]*\\r?\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))','m');const m=re.exec(s);if(!m)throw Error('Missing section '+name);return {body:m[1],replace:b=>s.slice(0,m.index)+`## ${name}\n\n${b.trim()}\n\n`+s.slice(m.index+m[0].length)}}
function issueTasks(s){return section(s,'Issues').body.split(/\r?\n/).map((line,index)=>{const m=/^- \[([ xX])\] (.+)$/.exec(line);return m?{index,done:m[1]!==' ',text:m[2]}:null}).filter(Boolean)}
function updateIssues(s,input){const sec=section(s,'Issues'),lines=sec.body.split(/\r?\n/),tasks=issueTasks(s);if(input.issueDone!==undefined){if(!Array.isArray(input.issueDone)||input.issueDone.some(i=>!Number.isSafeInteger(i)||i<0||i>=tasks.length))throw Error('Invalid issue task selection');const done=new Set(input.issueDone);tasks.forEach((t,i)=>{lines[t.index]=lines[t.index].replace(/^- \[[ xX]\]/,done.has(i)?'- [x]':'- [ ]')})}const issue=clean(input.issue);if(issue){if(issue.length>500)throw Error('Issue too long');lines.push('- [ ] '+issue)}return sec.replace(lines.join('\n'))}
function allocation(s){return section(s,'Allocated Inventory').body.split(/\r?\n/).filter(l=>/^\|\s*HP-\d+\s*\|/i.test(l)).map(l=>{const a=l.split('|').slice(1,-1).map(x=>x.trim());return {id:a[0],qty:Number(a[2]),cost:a[3]}})}
const revision=s=>crypto.createHash('sha256').update(s).digest('hex')
async function readBuild(ctx,id){
 if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(id))throw Error('Invalid build ID')
 const canonical=/^build-[a-f0-9]{16}$/.test(id)
 if(!canonical){
   const owned=await ctx.hdFetchJson('/api/v2/me/notes')
   const matches=Array.isArray(owned)?owned.filter(n=>ctx.primaryAlias(n)===id):[]
   const tags=matches.length===1?ctx.normalizeTags(matches[0].tags):[]
   if(!tags.includes('build')||tags.some(t=>['memex-wiki','memex-source-summary'].includes(t)))throw Error('Not an owned build')
 }
 const raw=await ctx.hdFetchJson('/api/v2/notes/'+encodeURIComponent(id))
 const fm=front(raw?.content)?.[1]||''
 const key=scalar(fm,'build_id')
 if(raw?.metadata?.permissions?.publiclyVisible!==false||
    (canonical?key!==id:!/^build-(?:[0-9]{6}|[a-f0-9]{16})$/i.test(key)))throw Error('Not a private build')
 return raw.content
}
const legacyBuild=s=>/^## Bill of Materials[ \t]*\r?$/m.test(s)&&!/^## Allocated Inventory[ \t]*\r?$/m.test(s)
function legacyDetail(ctx,id,s){
 const meta=front(s)[1]
 return {legacy:true,id,revision:revision(s),title:scalar(meta,'title')||id,
   url:ctx.HD2_URL+'/n/'+encodeURIComponent(id),status:scalar(meta,'build_status'),
   current:!/^current:[ \t]*false(?:[ \t]+#[^\r\n]*)?[ \t]*$/mi.test(meta)}
}
function legacyChange(s,input){
 if(input.legacy!==true||typeof input.current!=='boolean'||!['planning','assembly','deployment','benchmarking','ready'].includes(input.status)||
    Object.keys(input).some(k=>!['id','revision','legacy','current','status'].includes(k)))throw Error('Invalid legacy build edit')
 const fm=front(s)
 let meta=fm[1]
 for(const [key,value] of [['build_status',input.status],['current',String(input.current)]]){
   const re=new RegExp('^'+key+':[^\\r\\n]*','gm')
   const found=meta.match(re)||[]
   if(found.length>1)throw Error('Duplicate '+key)
   if(found.length)meta=meta.replace(re,line=>key+': '+value+(line.match(/[ \t]+#.*$/)?.[0]||''))
   else meta+=(s.includes('\r\n')?'\r\n':'\n')+key+': '+value
 }
 return fm[0].replace(fm[1],()=>meta)+s.slice(fm[0].length)
}
async function saveBuild(ctx,id,cookie,before,after){if(await readBuild(ctx,id)!==before)throw Error('Build changed; reload');if(after!==before){let start=0,end=0;while(start<before.length&&start<after.length&&before[start]===after[start])start++;while(end<before.length-start&&end<after.length-start&&before[before.length-1-end]===after[after.length-1-end])end++;await require('./task-realtime').writeRealtime({base:ctx.HD2_URL,noteId:id,cookie,before,after,edits:[{index:start,remove:before.length-start-end,insert:after.slice(start,after.length-end)}],verify:()=>readBuild(ctx,id)})}return {id}}
async function detail(ctx,id){const s=await readBuild(ctx,id);if(legacyBuild(s))return legacyDetail(ctx,id,s);const d=await load({...ctx,skipSpecs:true});const parts=allocation(s);if(d.failed||parts.some(p=>d.items.filter(x=>x.inventoryId===p.id).length!==1))throw Error("Current inventory incomplete or ambiguous; edit blocked");const labourRows=section(s,'Labour').body.trim().split(/\r?\n/).slice(2).filter(l=>l.trim());const labourCents=labourRows.reduce((sum,l)=>{const cells=l.split('|').slice(1,-1).map(x=>x.trim());if(cells.length!==5)throw Error('Invalid existing labour row');return sum+money(cells[4])},0);return {...d,id,issues:issueTasks(s),labourCents,revision:revision(s),parts,rate:scalar(front(s)[1],'labour_rate'),profit:scalar(front(s)[1],'overhead_percent'),status:scalar(front(s)[1],'build_status'),items:d.items.map(x=>({...x,available:x.available===null?null:x.available+(parts.find(p=>p.id===x.inventoryId)?.qty||0)}))}}
async function edit(ctx,input,cookie){if(input&&Object.hasOwn(input,'advertIntro'))return await suggestIntro(ctx,input);if(busy)throw Error('Another build operation running');busy=true;try{const id=String(input.id),before=await readBuild(ctx,id);if(revision(before)!==input.revision)throw Error('Build changed; reload before editing');if(Object.hasOwn(input,'advert'))return await writeAdvert(ctx,id,before,input,cookie);if(input.versionAction)return await versionBuild(ctx,id,before,input,cookie);if(input.hardwareOnly===true)return await attachHardware(ctx,id,before,input,cookie);if(legacyBuild(before))return await saveBuild(ctx,id,cookie,before,legacyChange(before,input));const old=allocation(before),c=await catalog(ctx,new Set()),inv=await inventory.load(ctx,c.owned);if(inv.failed)throw Error('Inventory read incomplete');const rate=money(input.rate),profit=overheadRate(input.profit);if(!['planning','assembly','deployment','benchmarking','ready'].includes(input.status))throw Error('Invalid status');if(!Array.isArray(input.parts)||input.parts.length>100)throw Error('Invalid parts');let total=0,unknown=false;const seen=new Set(),rows=[];for(const p of input.parts){const matches=inv.items.filter(x=>x.inventoryId===p.id),qty=Number(p.qty),previous=old.find(x=>x.id===p.id);if(matches.length!==1||seen.has(p.id)||!Number.isSafeInteger(qty)||qty<1)throw Error('Invalid part '+p.id);seen.add(p.id);const x=matches[0];if(x.quantity==null||qty>x.quantity-(c.used.get(p.id)||0)+(previous?.qty||0))throw Error('Insufficient stock '+p.id);const cost=x.unitCost==null||x.currency!=='GBP'?null:money(x.unitCost);if(cost===null)unknown=true;else total+=cost*qty;rows.push(`| ${p.id} | ${clean(x.product)} | ${qty} | ${cost===null?'Unknown':(cost/100).toFixed(2)} | Reserved |`)}
const fmt=n=>(n/100).toFixed(2);let after=section(before,'Allocated Inventory').replace('| Inventory ID | Component | Qty | Unit cost GBP | Status |\n|---|---|---:|---:|---|\n'+rows.join('\n'));let labour=section(after,'Labour').body.trim(),labourTotal=0;for(const line of labour.split(/\r?\n/).slice(2)){if(!line.trim())continue;const a=line.split('|').slice(1,-1).map(x=>x.trim());if(a.length!==5)throw Error('Invalid existing labour row');labourTotal+=money(a[4])}if(input.activity||input.hours){const activity=clean(input.activity),hours=Number(input.hours);if(!activity||!Number.isFinite(hours)||hours<=0||hours>1000)throw Error('Invalid labour entry');const cost=Math.round(hours*rate);labourTotal+=cost;labour+=`\n| ${new Date().toISOString().slice(0,10)} | ${activity} | ${hours} | ${fmt(rate)} | ${fmt(cost)} |`}after=section(after,'Labour').replace(labour);after=section(after,'Cost Summary').replace(`| Item | GBP |\n|---|---:|\n| Parts | ${unknown?'Unknown':fmt(total)} |\n| Labour | ${fmt(labourTotal)} |\n| Cost to date | ${unknown?'Unknown':fmt(total+labourTotal)} |\n| Overhead (${fmt(profit)}%) | ${unknown?'Unknown':fmt(overheadCost(total+labourTotal,profit))} |\n| Target sale price | ${unknown?'Unknown':fmt(total+labourTotal+overheadCost(total+labourTotal,profit))} |`);for(const [k,v] of Object.entries({labour_rate:fmt(rate),build_status:input.status}))after=after.replace(new RegExp('^'+k+':[^\\r\\n]*','m'),k+': '+v);{const fm=front(after);let meta=fm[1].replace(/^target_profit:[^\r\n]*(?:\r?\n|$)/m,'');if(/^overhead_percent:/m.test(meta))meta=meta.replace(/^overhead_percent:[^\r\n]*/m,'overhead_percent: '+fmt(profit));else meta+='\n'+'overhead_percent: '+fmt(profit);after=after.slice(0,fm.index)+fm[0].replace(fm[1],()=>meta)+after.slice(fm.index+fm[0].length)}if(input.issue||input.issueDone!==undefined)after=updateIssues(after,input);if(input.benchmark)after=section(after,'LLM Benchmarks').replace(section(after,'LLM Benchmarks').body.trim()+'\n\n- '+clean(input.benchmark));return await saveBuild(ctx,id,cookie,before,after);}finally{busy=false}}
module.exports.detail=detail;module.exports.edit=edit
async function exclusiveStock(fn){
 if(busy)throw Error('A build or inventory change is in progress. Try again shortly.')
 busy=true
 try{return await fn()}finally{busy=false}
}
function deleteStock(ctx,input){
 return exclusiveStock(async()=>{
  const {alias,inventoryId,confirmId,revision:expected}=input||{}
  if(typeof alias!=='string'||!/^[a-zA-Z0-9_-]{1,200}$/.test(alias)||typeof inventoryId!=='string'||!/^HP-\d+$/i.test(inventoryId)||confirmId!==inventoryId||typeof expected!=='string'||!/^[a-f0-9]{64}$/.test(expected))throw Error('Confirm the exact inventory ID.')
  const notes='/api/v2/me/notes',path='/api/v2/notes/'+encodeURIComponent(alias)
  const list=async()=>{
   const owned=await ctx.hdFetchJson(notes)
   if(!Array.isArray(owned))throw Error('Cannot verify owned notes.')
   return owned
  }
  const build=n=>ctx.normalizeTags(n.tags).includes('build')||/^build-/i.test(ctx.primaryAlias(n)||'')||/^BUILD-/i.test(n.title||'')
  function target(owned){
   const rows=owned.filter(n=>ctx.primaryAlias(n)===alias)
   if(rows.length!==1)throw Error('No unique owned note. Refresh Inventory.')
   const n=rows[0], tags=ctx.normalizeTags(n.tags)
   if(build(n)||require('./required-parts').candidate(n,tags)||tags.some(t=>['spec','specification','memex-wiki','memex-source-summary'].includes(t))||(!tags.includes('inventory')&&!/^hp-\d+$/i.test(alias)))throw Error('Only stock notes can be deleted.')
   return n
  }
  const owned=await list()
  target(owned)
  const blocks=[]
  for(const n of owned.filter(build)){
   const id=ctx.primaryAlias(n)
   if(!id)throw Error('Cannot verify a build without an alias.')
   const raw=await ctx.hdFetchJson('/api/v2/notes/'+encodeURIComponent(id))
   if(typeof raw?.content!=='string'||!raw.content.trim())throw Error('Cannot verify build '+id)
   if(raw.content.split(/\r?\n/).some(line=>/^\s*\|/.test(line)&&new RegExp('\\b'+inventoryId+'\\b','i').test(line)))blocks.push(n.title||id)
  }
  if(blocks.length)throw Error('Remove '+inventoryId+' from these builds first, including archived builds where applicable — '+blocks.join(', '))
  const fresh=await list(), n=target(fresh)
  const keys=rows=>JSON.stringify(rows.filter(build).map(x=>[ctx.primaryAlias(x),x.updatedAt,x.lastChangedAt,x.version]).sort())
  if(keys(owned)!==keys(fresh))throw Error('Build list changed. Refresh Inventory.')
  const raw=await ctx.hdFetchJson(path)
  if(raw?.metadata?.permissions?.publiclyVisible!==false||typeof raw.content!=='string')throw Error('Cannot verify private stock note.')
  const item=inventory.parse(raw.content,{title:n.title||alias})
  if(!item||item.inventoryId!==inventoryId||revision(raw.content)!==expected||scalar(front(raw.content)?.[1]||'','build_id'))throw Error('Note changed or ID mismatch. Refresh Inventory.')
  let response
  try{
   ;({response}=await ctx.traffic.request(()=>ctx.fetch(ctx.HD2_URL+path,{
    method:'DELETE',headers:{...ctx.bearerHeaders(),'content-type':'application/json'},
    body:JSON.stringify({keepMedia:true}),redirect:'error',signal:AbortSignal.timeout(15000)
   })))
  }catch(e){if(e.statusCode===429)throw e;throw Error('Deletion outcome unknown. Refresh Inventory before retrying.')}
  if(response.status!==204)throw Error('HedgeDoc returned HTTP '+response.status+'. Refresh Inventory to check the result.')
  let remaining
  try{remaining=await list()}catch{throw Error('HedgeDoc accepted deletion. Refresh Inventory to verify.')}
  if(remaining.some(x=>ctx.primaryAlias(x)===alias))throw Error('Note still listed. Refresh Inventory to verify.')
  return {ok:true,inventoryId}
 })
}
module.exports.deleteStock=deleteStock
module.exports.exclusiveStock=exclusiveStock

