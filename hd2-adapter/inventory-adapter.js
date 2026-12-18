'use strict'
function parse(content, summary) {
  const text = String(content || '')
  const yaml = /^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] || ''
  if (/^tags:[^\r\n]*(?:memex-wiki|memex-source-summary)\b/m.test(yaml) || /^\s*-\s*["']?memex-(?:wiki|source-summary)["']?\s*$/m.test(yaml)) return null
  const field = key => { const m = new RegExp('^'+key+':\\s*([^\\r\\n]*)','m').exec(yaml); return m ? m[1].trim().replace(/^(["'])(.*)\1$/, '$2') : '' }
  const managed = /<!-- hp-inventory:managed:start -->([\s\S]*?)<!-- hp-inventory:managed:end -->/.exec(text)?.[1] || text
  const table = new Map()
  for (const line of managed.split(/\r?\n/)) { const m = /^\s*\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|\s*$/.exec(line); if(m) table.set(m[1].toLowerCase(),m[2]) }
  const id = field('inventory_id') || /\*\*Inventory ID:\*\*\s*`?(HP-\d+)\b/i.exec(managed)?.[1] || /\bHP-\d+\b/i.exec(summary.title)?.[0]
  if (!id || !/^HP-\d+$/i.test(id)) return null
  const value = (key,label) => field(key) || table.get(label) || ''
  const number = s => /^\d+(?:\.\d+)?$/.test(s) && Number.isFinite(Number(s)) ? Number(s) : null
  const qty = number(value('quantity','quantity'))
  return {...summary, inventoryId:id.toUpperCase(), product: /^#\s+(.+)$/m.exec(managed)?.[1] || summary.title, category:value('category','category'), condition:value('condition','condition'), location:value('storage_location','storage location'), partNumber:table.get('part number') || '', quantity:Number.isInteger(qty)?qty:null, unitCost:number(value('unit_cost','unit cost')), currency:field('currency') || 'GBP'}
}
async function load({hdFetchJson,primaryAlias,normalizeTags,HD2_URL}) {
  const owned = await hdFetchJson('/api/v2/me/notes')
  if(!Array.isArray(owned)) throw Error('Invalid HedgeDoc notes response')
  const candidates = owned.filter(n=>!normalizeTags(n.tags).some(t=>['memex-wiki','memex-source-summary'].includes(t)) && (normalizeTags(n.tags).includes('inventory') || /^hp-\d+$/i.test(primaryAlias(n)||'')))
  const items=[]; let failed=0
  for(let i=0;i<candidates.length;i+=8) await Promise.all(candidates.slice(i,i+8).map(async n=>{try {const id=primaryAlias(n); if(!id) throw Error('Missing alias'); const raw=await hdFetchJson('/api/v2/notes/'+encodeURIComponent(id)); if(typeof raw?.content!=='string') throw Error('Missing content'); const item=parse(raw.content,{alias:id,revision:revision(raw.content),title:String(n.title||id),url:HD2_URL+'/n/'+encodeURIComponent(id)}); if(item) items.push(item)}catch{failed++}}))
  return {items:items.sort((a,b)=>a.inventoryId.localeCompare(b.inventoryId)),failed,at:new Date().toISOString()}
}
module.exports={parse,load}
const revision=s=>require('crypto').createHash('sha256').update(s).digest('hex')
function costMarkdown(before,cost){
 const m=/^---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(before);if(!m)throw Error('Missing YAML frontmatter');
 if(typeof cost!=='string'||(cost!==''&&!/^\d{1,7}(?:\.\d{1,2})?$/.test(cost)))throw Error('Enter a nonnegative GBP amount with up to two decimals, or blank');
 const nl=before.includes('\r\n')?'\r\n':'\n';let yaml=m[1];
 for(const [key,value] of [['unit_cost',cost===''?'null':Number(cost).toFixed(2)],['currency','GBP']]){const re=new RegExp('^'+key+':[ \\t]*[^\\r\\n]*','gm');const matches=[...yaml.matchAll(re)];if(matches.length>1)throw Error('Duplicate YAML '+key);if(matches.length){if(!/^\s*(?:null|["']?GBP["']?|\d+(?:\.\d+)?|["']\d+(?:\.\d+)?["'])?\s*$/.test(matches[0][0].slice(key.length+1)))throw Error('Unsupported YAML '+key);yaml=yaml.replace(re,key+': '+value)}else yaml+=nl+key+': '+value}
 return before.slice(0,m.index)+ '---'+nl+yaml+nl+'---'+(m[0].endsWith('\n')?nl:'')+before.slice(m[0].length)
}
async function updateCost(ctx,input,cookie){
 const id=input.alias;if(typeof id!=='string'||!id||id.length>200)throw Error('Invalid note alias');const owned=await ctx.hdFetchJson('/api/v2/me/notes');const n=owned.find(n=>ctx.primaryAlias(n)===id);if(!n)throw Error('Inventory note not owned');const tags=ctx.normalizeTags(n.tags);if(tags.some(t=>['memex-wiki','memex-source-summary'].includes(t))||(!tags.includes('inventory')&&!/^hp-\d+$/i.test(id)))throw Error('Not an inventory note');
 const read=async()=>{const r=await ctx.hdFetchJson('/api/v2/notes/'+encodeURIComponent(id));if(typeof r?.content!=='string')throw Error('Missing note');return r.content};const before=await read();const item=parse(before,{title:n.title||id});if(!item||item.currency!=='GBP')throw Error('Not a GBP inventory note');if(revision(before)!==input.revision)throw Error('Note changed; refresh Inventory');const after=costMarkdown(before,input.cost);if(after!==before){const oldEnd=/^---[ \t]*\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(before)[0].length;const newEnd=after.length-before.length+oldEnd;await require('./task-realtime').writeRealtime({base:ctx.HD2_URL,noteId:id,cookie,before,after,edits:[{index:0,remove:oldEnd,insert:after.slice(0,newEnd)}],verify:read})}return {ok:true}
}
module.exports.updateCost=updateCost;module.exports.costMarkdown=costMarkdown
