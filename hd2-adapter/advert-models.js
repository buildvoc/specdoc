'use strict'
// Only the title and two numeric scores may leave the private advert editor.
const seeds=['e0xadspk84kak6dx8ftdm8cx6w','99ryexv8t6w4et7xm8n15d7kt8']
const key=value=>String(value||'').trim().toLowerCase().split(/[\\/]/).pop().replace(/\.gguf$/,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')
function parse(content){
 const match=/^---\n([\s\S]+?)\n---\n([\s\S]*)$/.exec(String(content).replace(/\r/g,''))
 if(!match)return
 const [,meta,body]=match
 const field=name=>{
  const lines=meta.split('\n').filter(x=>x.startsWith(name+':'))
  return lines.length===1?lines[0].slice(name.length+1).trim():''
 }
 const tags=field('tags').replace(/^\[|\]$/g,'').split(',').map(x=>x.trim().replace(/^["']|["']$/g,''))
 if(!tags.includes('model-card')||!tags.includes('advert-model')||!['approved','ready','draft','published'].includes(field('status')))return
 const title=field('title').replace(/^["']|["']$/g,'')
 if(!/^[a-z0-9][a-z0-9 .+()_-]{1,69}$/i.test(title)||title==='Untitled')return
 let ids
 try{ids=JSON.parse(field('model_ids'))}catch{return}
 if(!Array.isArray(ids)||!ids.length||!ids.every(v=>typeof v==='string'&&key(v)))return
 function score(name){
  const rows=body.split('\n').map(l=>l.split('|').map(v=>v.trim())).filter(r=>r.length===5&&r[1]===name)
  if(rows.length!==1)return
  const value=rows[0][3].replace(/^\*\*(.*)\*\*$/,'$1')
  if(/^\d{1,3}(?:\.\d+)?%$/.test(value)&&parseFloat(value)<=100)return value
 }
 const knowledge=score('MMLU Pro'),coding=score('LiveCodeBench v6')
 if(knowledge&&coding)return {keys:new Set(ids.map(key)),text:title+' — published scores: '+knowledge+' for knowledge and reasoning, '+coding+' for coding. Results on this PC may vary.'}
}
async function attach(ctx,facts){
 if(!Array.isArray(facts?.choices)||!facts.choices.length)return facts
 try{
  const notes=await ctx.hdFetchJson('/api/v2/me/notes')
  const ids=new Set(seeds)
  for(const n of notes){
   const id=ctx.primaryAlias(n),tags=ctx.normalizeTags(n.tags)
   if(tags.includes('model-card')&&/^[a-zA-Z0-9_-]{1,128}$/.test(id||''))ids.add(id)
  }
  const cards=new Map()
  for(const id of ids){
   let note
   try{note=await ctx.hdFetchJson('/api/v2/notes/'+encodeURIComponent(id))}
   catch(e){if(e.statusCode===404||/\b404\b/.test(e.message))continue;throw e}
   const card=parse(note?.content)
   if(card)cards.set(note.metadata?.id||ctx.primaryAlias(note.metadata||{})||id,card)
  }
  for(const row of facts.choices){
   if(!row.verified||!row.usable)continue
   const matches=[...cards.values()].filter(c=>c.keys.has(key(row.model)))
   if(matches.length===1)row.card=matches[0].text
  }
 }catch{console.warn('Advert model cards unavailable. Keeping local timings only.')}
 return facts
}
module.exports={attach,parse}
