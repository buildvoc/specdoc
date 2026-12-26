'use strict'
const stateTags=['required','ordered','fulfilled','cancelled','received']
function candidate(n,tags){
  return !tags.some(t=>['memex-wiki','memex-source-summary'].includes(t)) &&
    (tags.some(t=>['required','ordered'].includes(t)) || /^(required|ordered)\s*[-:–—]/i.test(n.title||''))
}
function parse(text,n,alias,base,tags){
  const fm=/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1]
  if(!fm||/\bmemex-(wiki|source-summary)\b/i.test(fm))return null
  const field=k=>(new RegExp('^'+k+':[ \\t]*([^\\r\\n]*)','mi').exec(fm)?.[1]||'').trim().replace(/^(['"])(.*)\1$/,'$2').trim()
  const status=field('status').toLowerCase()||tags.find(t=>stateTags.includes(t))
  if(!['required','ordered'].includes(status))return null
  const qty=Number(field('quantity_required'))
  if(!Number.isSafeInteger(qty)||qty<1)return null
  const row=k=>(new RegExp('^\\|[ \\t]*'+k+'[ \\t]*\\|[ \\t]*([^|\\r\\n]+)\\|','mi').exec(text)?.[1]||'').trim()
  const product=(/^#[ \t]+(.+)$/m.exec(text)?.[1]||field('title')||n.title||alias).replace(/^(required|ordered)\s*[-:–—]\s*/i,'').trim()
  const cost=field('estimated_unit_cost')
  const revision=require('node:crypto').createHash('sha256').update(text).digest('hex')
  return {product,alias,revision,status,quantityRequired:qty,category:field('category')||row('Category'),
    manufacturer:field('manufacturer')||row('Manufacturer'),brand:field('brand')||row('Brand'),
    partNumber:field('part_number')||row('Part number'),currency:field('currency')||'GBP',
    estimate:/^\d{1,7}(?:\.\d{1,2})?$/.test(cost)?Number(cost):null,url:base+'/n/'+encodeURIComponent(alias)}
}
async function load(ctx,owned){
  const {hdFetchJson,primaryAlias,normalizeTags,HD2_URL,readItem}=ctx
  const required=[]
  let errors=0
  for(const n of owned){
    const tags=normalizeTags(n.tags)
    if(!candidate(n,tags))continue
    const id=primaryAlias(n)||n.id||n.uuid
    if(typeof id!=='string'||!id){errors++;continue}
    const read=async()=>{
      const raw=await hdFetchJson('/api/v2/notes/'+encodeURIComponent(id))
      if(typeof raw?.content!=='string')throw Error('Unreadable request')
      return parse(raw.content,n,id,HD2_URL,tags)
    }
    try{
      const item=readItem?await readItem(n,'required:'+id,read):await read()
      if(item)required.push(item)
    }catch(e){if(e.statusCode===429)throw e;errors++}
  }
  return {required,requiredErrors:errors}
}
module.exports={load,candidate,parse}
