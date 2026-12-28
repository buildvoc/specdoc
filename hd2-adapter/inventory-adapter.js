'use strict'
// Only discovery receives full label evidence. Inventory can request the serial separately.
const perfKey=Symbol('inventory benchmark')
const identity = Symbol('discovery identity')
function excludedYaml(yaml) { return (/^tags:[^\r\n]*(?:memex-wiki|memex-source-summary)\b/m.test(yaml) || /^\s*-\s*["']?memex-(?:wiki|source-summary)["']?\s*$/m.test(yaml)) }
function excluded(text) {
  return excludedYaml(/^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] || '')
}
function parse(content, summary) {
  const text = String(content || '')
  const yaml = /^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] || ''
  if (excludedYaml(yaml)) return null
  const field = key => { const m = new RegExp('^'+key+':[ \\t]*([^\\r\\n]*)','m').exec(yaml); return m ? m[1].trim().replace(/^(["'])(.*)\1$/, '$2') : '' }
  const managed = /<!-- hp-inventory:managed:start -->([\s\S]*?)<!-- hp-inventory:managed:end -->/.exec(text)?.[1] || text
  const table = new Map()
  for (const line of managed.split(/\r?\n/)) { const m = /^\s*\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|\s*$/.exec(line); if(m) table.set(m[1].toLowerCase(),m[2]) }
  const id = field('inventory_id') || /\*\*Inventory ID:\*\*\s*`?(HP-\d+)\b/i.exec(managed)?.[1] || /\bHP-\d+\b/i.exec(summary.title)?.[0]
  if (!id || !/^HP-\d+$/i.test(id)) return null
  const value = (key,label) => field(key) || table.get(label) || ''
  const number = s => /^\d+(?:\.\d+)?$/.test(s) && Number.isFinite(Number(s)) ? Number(s) : null
  const label = /^\s*-\s*\*\*Raw label text:\*\*\s*([^\r\n]*)/m.exec(managed)?.[1] || ''
  const manufacturerModel = value('manufacturer_model','manufacturer model') || value('model_number','model number') || (value('manufacturer','manufacturer').toLowerCase()==='samsung' && value('category','category').toLowerCase()==='memory' ? /\bM[0-9]{3}[A-Z0-9]{5,12}-[A-Z0-9]{3,5}\b/i.exec(label)?.[0] || '' : '')
  const qty = number(value('quantity','quantity'))
  const details = {
    serialNumber: value('serial_number','serial number') || value('serial','serial') || value('serial_numbers','serial numbers'),
    ctNumber: value('ct_number','ct number') || value('ct','ct'),
    model: value('model','model') || value('manufacturer_part_number','manufacturer part number'),
    labelEvidence: label.slice(0,2048)
  }
  return {...summary, [identity]:details,[perfKey]:performanceOf(text), inventoryId:id.toUpperCase(), manufacturerModel, product: /^#\s+(.+)$/m.exec(managed)?.[1] || summary.title, category:value('category','category'), condition:value('condition','condition'), location:value('storage_location','storage location'), partNumber:value('part_number','part number'), brand:value('brand','brand'), manufacturer:value('manufacturer','manufacturer'), description:value('description','description'), spareNumber:value('spare_number','spare number'), assemblyNumber:value('assembly_number','assembly number'), formFactor:value('form_factor','form factor'), interface:value('interface','interface'),  quantity:Number.isInteger(qty)?qty:null, unitCost:number(value('unit_cost','unit cost')), currency:field('currency') || 'GBP'}
}
async function load({includeRequired=false,includeSerial=false,hdFetchJson,primaryAlias,normalizeTags,HD2_URL,readItem,discoveryIdentity,nvmeCompare}, listed) {
  const owned = listed ?? await hdFetchJson('/api/v2/me/notes')
  if(!Array.isArray(owned)) throw Error('Invalid HedgeDoc notes response')
  const requests=require('./required-parts')
  const extras=includeRequired?await requests.load({hdFetchJson,primaryAlias,normalizeTags,HD2_URL,readItem:typeof readItem==='function'?readItem:undefined},owned):{}
  const candidates = owned.filter(n=>!requests.candidate(n,normalizeTags(n.tags)) && !normalizeTags(n.tags).some(t=>['memex-wiki','memex-source-summary'].includes(t)) && (normalizeTags(n.tags).includes('inventory') || /^hp-\d+$/i.test(primaryAlias(n)||'')))
  const items=[]; let failed=0
  for(let i=0;i<candidates.length;i+=2) await Promise.all(candidates.slice(i,i+2).map(async n=>{try {const id=primaryAlias(n); if(!id) throw Error('Missing alias');
    const read = async () => {
      const raw=await hdFetchJson('/api/v2/notes/'+encodeURIComponent(id)); if(typeof raw?.content!=='string') throw Error('Missing content'); const parsed=parse(raw.content,{alias:id,revision:revision(raw.content),title:String(n.title||id),url:HD2_URL+'/n/'+encodeURIComponent(id)})
      if(discoveryIdentity && !parsed && !excluded(raw.content)) throw Error('Invalid inventory note')
      return parsed
    }
    const item = readItem ? await readItem(n,id,read) : await read()
    if(item) items.push(discoveryIdentity ? {...item,...item[identity],...(nvmeCompare?{nvmePerf:item[perfKey]}:{})} : includeSerial ? {...item,serialNumber:item[identity]?.serialNumber||""} : item)
  }catch(error){
    if (error.statusCode === 429) throw error
    console.error("[INVENTORY FAILED]", primaryAlias(n), n.title, error.statusCode, error.message)
    failed++
  }}))
  return {...extras,items:items.sort((a,b)=>a.inventoryId.localeCompare(b.inventoryId)),failed,at:new Date().toISOString()}
}
module.exports={parse,load}
const perfStart='<!-- specdoc-nvme-results-start -->',perfEnd='<!-- specdoc-nvme-results-end -->'
const perfFields={serial:'Drive serial',model:'Drive model',time:'SMART checked UTC',smart:'SMART health',wear:'Percentage used',temp:'Temperature °C',hours:'Power-on hours',spare:'Spare %',warning:'Critical warning',errors:'Media errors',unsafe:'Unsafe shutdowns',benchTime:'Benchmark UTC',read:'Sequential read MB/s',write:'Sequential write MB/s',iops:'4 KiB QD1 random read IOPS',gpuSecs:'NVMe to VRAM seconds',gpuBytes:'VRAM transfer bytes',gpuName:'CUDA GPU',gpuSource:'VRAM source',gpuTime:'VRAM test UTC',gpuKey:'GPU identity',gpuSample:'File SHA256 or sample ID'}
function performanceOf(text){
 const start=text.indexOf(perfStart),end=text.indexOf(perfEnd)
 if(start<0||end<start||text.lastIndexOf(perfStart)!==start||text.lastIndexOf(perfEnd)!==end)return null
 const lines=text.slice(start,end).split(/\r?\n/)
 const out={}
 for(const [k,label] of Object.entries(perfFields)){
  const line=lines.find(l=>l.startsWith('| '+label+' | '))
  if(!line)continue
  const v=line.split('|')[2].trim()
  if(['serial','model','time','smart','benchTime','gpuName','gpuSource','gpuTime','gpuKey','gpuSample'].includes(k))out[k]=v
  else if(/^\d+(?:\.\d+)?$/.test(v))out[k]=Number(v)
 }
 return out
}
function perfEdit(before,x){
 const prev=performanceOf(before)
 const nl=before.includes('\r\n')?'\r\n':'\n'
 if(!prev&&(before.includes(perfStart)||before.includes(perfEnd)))throw Error('Check inventory benchmark markers')
 if(prev&&(prev.serial!==x.serial||!(Date.parse(prev.time)<Date.parse(x.time))))throw Error('Different drive or newer SMART data. Refresh and check again.')
 const fields={...x}
 if(!x.gpuSecs&&prev?.gpuSecs)for(const k of ['gpuName','gpuSource','gpuTime','gpuKey','gpuSample','gpuSecs','gpuBytes'])fields[k]=prev[k]
 if(!x.read&&prev?.read)for(const k of ['benchTime','read','write','iops'])fields[k]=prev[k]
 const lines=[perfStart,'## NVMe health and performance','','| Metric | Reading |','|---|---|']
 for(const [k,label] of Object.entries(perfFields))if(fields[k]!=null)lines.push('| '+label+' | '+fields[k]+' |')
 lines.push(perfEnd)
 const index=prev?before.indexOf(perfStart):before.length
 const remove=prev?before.indexOf(perfEnd)+perfEnd.length-index:0
 const insert=(prev?'':nl+nl)+lines.join(nl)+(prev?'':nl)
 return {index,remove,insert}
}
module.exports.perfEdit=perfEdit

const revision=s=>require('crypto').createHash('sha256').update(s).digest('hex')
function costMarkdown(before,cost){
 const m=/^---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(before);if(!m)throw Error('Missing YAML frontmatter');
 if(typeof cost!=='string'||(cost!==''&&!/^\d{1,7}(?:\.\d{1,2})?$/.test(cost)))throw Error('Enter a nonnegative GBP amount with up to two decimals, or blank');
 const nl=before.includes('\r\n')?'\r\n':'\n';let yaml=m[1];
 for(const [key,value] of [['unit_cost',cost===''?'null':Number(cost).toFixed(2)],['currency','GBP']]){const re=new RegExp('^'+key+':[ \\t]*[^\\r\\n]*','gm');const matches=[...yaml.matchAll(re)];if(matches.length>1)throw Error('Duplicate YAML '+key);if(matches.length){if(!/^\s*(?:null|["']?GBP["']?|\d+(?:\.\d+)?|["']\d+(?:\.\d+)?["'])?\s*$/.test(matches[0][0].slice(key.length+1)))throw Error('Unsupported YAML '+key);yaml=yaml.replace(re,key+': '+value)}else yaml+=nl+key+': '+value}
 return before.slice(0,m.index)+ '---'+nl+yaml+nl+'---'+(m[0].endsWith('\n')?nl:'')+before.slice(m[0].length)
}
async function updateCost(ctx,input,cookie){
 if(input.kind==='required') return require('./required-estimate').updateEstimate(ctx,input,cookie)
 const id=input.alias;if(typeof id!=='string'||!id||id.length>200)throw Error('Invalid note alias');const owned=await ctx.hdFetchJson('/api/v2/me/notes');const n=owned.find(n=>ctx.primaryAlias(n)===id);if(!n)throw Error('Inventory note not owned');const tags=ctx.normalizeTags(n.tags);if(tags.some(t=>['memex-wiki','memex-source-summary'].includes(t))||(!tags.includes('inventory')&&!/^hp-\d+$/i.test(id)))throw Error('Not an inventory note');
 const read=async()=>{const r=await ctx.hdFetchJson('/api/v2/notes/'+encodeURIComponent(id));if(typeof r?.content!=='string')throw Error('Missing note');return r.content};const before=await read();const item=parse(before,{title:n.title||id});if(!item||item.currency!=='GBP')throw Error('Not a GBP inventory note');if(revision(before)!==input.revision)throw Error('Note changed; refresh Inventory');const after=costMarkdown(before,input.cost);if(after!==before){const oldEnd=/^---[ \t]*\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(before)[0].length;const newEnd=after.length-before.length+oldEnd;await require('./task-realtime').writeRealtime({base:ctx.HD2_URL,noteId:id,cookie,before,after,edits:[{index:0,remove:oldEnd,insert:after.slice(0,newEnd)}],verify:read})}return {ok:true}
}
module.exports.updateCost=updateCost;module.exports.costMarkdown=costMarkdown
