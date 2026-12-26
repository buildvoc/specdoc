'use strict'
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
function buildList(builds){
 const count=builds.filter(b=>b.current===false).length
 return `<section aria-label="Build list">
 ${count?'<input type="checkbox" id="show-archived" autocomplete="off"> <label for="show-archived">Show archived builds ('+count+')</label>':''}
 <div class="machine-grid">${builds.map(b=>require('./tiles').machine(b,false,esc)).join('')}</div>
 </section>`
}
function page(data,selected=[]){return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SpecDoc Builds</title><style>#show-archived:not(:checked)~.archived{display:none}label[for=show-archived]{display:inline;cursor:pointer}#show-archived{vertical-align:middle}*{box-sizing:border-box}body{font:14px/1.5 system-ui,sans-serif;background:#f3f6fa;color:#172538;margin:0 auto;padding:clamp(14px,3vw,32px);max-width:1250px}a{color:#245e9e;text-underline-offset:3px}h1{font-size:clamp(21px,3vw,30px);line-height:1.25;margin:18px 0 22px;overflow-wrap:anywhere}h2{font-size:19px;margin:20px 0 8px}nav{display:flex;flex-wrap:wrap;gap:16px;padding:12px 0;border-bottom:1px solid #dce3eb}form{display:grid;gap:12px;background:white;border:1px solid #dce3eb;border-radius:16px;padding:clamp(12px,2vw,24px);box-shadow:0 4px 18px #1725380a;min-width:0}label{display:flex;align-items:center;flex-wrap:wrap;gap:8px 16px;margin:0;font-weight:550}label>input:not([type=checkbox]),label>select{flex:1 1 220px;min-width:0;max-width:100%}input,select,button{font:inherit;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;background:white;color:inherit}input[type=checkbox]{accent-color:#245e9e;width:18px;height:18px;flex:none}input:focus,select:focus,button:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}button{background:#245e9e;color:white;border:0;font-weight:650;cursor:pointer;justify-self:start;padding:11px 20px}button:disabled{opacity:.55;cursor:wait}fieldset{min-width:0;border:1px solid #dce3eb;border-radius:12px;padding:12px}legend{font-weight:700;padding:0 8px}table{width:100%;border-collapse:collapse;font-size:13px}td,th{padding:10px 8px;text-align:left;border-bottom:1px solid #e5eaf0}th{background:#edf2f7;font-weight:650}tr:nth-child(even){background:#f8fafc}td input[type=number]{width:76px}.scroll{overflow:auto;max-width:100%}form>p{margin:0;color:#526276}#result:not(:empty){padding:10px 14px;background:#fff4e5;color:#854d0e;border-radius:8px}#result:empty{display:none}form>section{border:1px solid #dce7f4!important;border-radius:12px!important;max-width:none!important}#sale{font-size:clamp(20px,3vw,30px)!important}#edit>h2{border-top:1px solid #e5eaf0;padding-top:16px}@media(max-width:520px){label>input:not([type=checkbox]),label>select{flex-basis:100%}td,th{padding:7px 5px}button{width:100%}}</style></head><body><nav><a href="/">Specifications</a><a href="/?mode=tasks">Tasks</a><a href="/?mode=inventory">Inventory</a><a href="/?mode=builds">Builds</a><a href="/?mode=benchmarks">Benchmarks</a></nav><h1>Builds</h1><p><a href="/?mode=discover-build">Discover Build from IP</a></p><p>Private HedgeDoc records. Unknown costs remain unknown.</p>${buildList(data.builds)}<h2>Create Build</h2><form id="build"><label>Name <input name="name" required maxlength="120"></label><label>Operating system <input name="os" required maxlength="120" placeholder="Ubuntu 24.04 LTS"></label><label>Labour rate GBP/hour <input name="rate" type="number" min="0" step="0.01" required></label><label>Overhead % (parts + labour) <input name="profit" type="number" min="0" max="1000" step="0.01" required></label><fieldset><legend>Inventory</legend><div class="scroll"><table><tr><th>Select</th><th>Part</th><th>Available</th><th>Qty</th><th>Unit cost GBP</th></tr>${data.items.map(x=>`<tr><td><input type="checkbox" name="part" value="${esc(x.inventoryId)}" ${x.available>0?'':'disabled'} ${selected.includes(x.inventoryId)&&x.available>0?'checked':''}></td><td>${esc(x.inventoryId)} · ${esc(x.product)}</td><td>${esc(x.available??'Unknown')}</td><td><input type="number" min="1" max="${Math.max(1,x.available||0)}" value="1" aria-label="Quantity"></td><td>${esc(x.unitCost??'Unknown')}</td></tr>`).join('')}</table></div></fieldset><fieldset><legend>Software specifications</legend>${data.specs.map(s=>`<label><input type="checkbox" name="spec" value="${esc(s.id)}"> ${esc(s.title)} — ${esc(s.repo)}</label>`).join('')}</fieldset><button>Create private build</button><p id="result" role="status"></p></form><script>document.querySelector('#build').addEventListener('submit',async e=>{e.preventDefault();const f=e.target,b=f.querySelector('button'),r=document.querySelector('#result');const parts=[...f.querySelectorAll('[name=part]:checked')].map(x=>({id:x.value,qty:Number(x.closest('tr').querySelector('[type=number]').value)}));if(!parts.length){r.textContent='Select parts';return}b.disabled=true;try{const response=await fetch('/api/builds/create',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:f.elements.name.value,os:f.elements.os.value,rate:f.elements.rate.value,profit:f.elements.profit.value,parts,specs:[...f.querySelectorAll('[name=spec]:checked')].map(x=>x.value)})});const d=await response.json();if(!response.ok)throw Error(d.error||'Create failed');r.textContent='Created '+d.id;location.assign('/?mode=builds')}catch(err){r.textContent=err.message;b.disabled=false}})</script></body></html>`}
module.exports={page}
function listingCopy(f){
 const title='Tech Revival – AI setup and support on upcycled PCs'
 const body=['We reuse working computer parts to give older PCs a second life. We set up AI that runs locally using open-source software.','We’ll show you how to draft emails, write invitations and summarise letters. Ongoing support is available.']
 const examples=[]
 for(const [key,label] of [['Invitation','an invitation'],['Essay','a 500-word essay']]){
  const t=f.times?.[key]
  if(t>0)examples.push(label+' in '+(t<0.1?'under 0.1':Number(t.toFixed(1)))+(Number(t.toFixed(1))===1?' second':' seconds'))
 }
 if(examples.length)body.push('With the AI already running, our test produced '+examples.join(' and ')+'.')
 body.push('Message Tech Revival for a quote.')
 return {title,description:body.join('\n\n')}
}
module.exports.listingCopy=listingCopy
function computerCopy(f){
 const p=f.parts||{}
 const system=(f.system||p.system||'').replace(/ (?:MT|SFF)$/i,'')
 const cpu=(f.cpu||p.cpu||'').split('-')[0]
 const name=system||'Desktop PC'
 const title='Tech Revival – '+name+' with a personal AI writing assistant'
 const parts=[]
 if(cpu)parts.push('Intel Core '+cpu+' processor for everyday tasks')
 if(f.memory)parts.push(f.memory+' GB of memory for running several apps at once')
 else if(p.memory)parts.push('Memory for running everyday apps')
 const disks=(f.disks||[]).map(d=>d.replace(/(?:NVMe|SATA) SSD/i,'solid-state drive'))
 if(disks.length>1&&disks.every(d=>/^\d+ GB solid-state drive$/.test(d))){
  const sum=disks.reduce((n,d)=>n+parseInt(d,10),0)
  parts.push('Approximately '+(sum>=200?Math.round(sum/50)*50:sum)+' GB of storage across '+disks.length+' solid-state drives')
 }else if(disks.length)parts.push(disks.join(' and ')+' for your files and photos')
 else if(p.ssd)parts.push('Solid-state storage for quick starts and file access')
 const card=f.gpu||p.gpu
 if(card)parts.push('Dedicated graphics to run AI on the computer')
 if(p.wifi)parts.push('Wi-Fi for wireless internet access')
 if(p.psu)parts.push(p.psu+' watt power supply')
 if(f.os)parts.push('Ubuntu operating system')
 const body=['Need a hand replying to a letter? Turn a few notes into a first draft, then edit it in your own words.',(f.planning?'Planned build. ':'')+'The AI runs on this upcycled PC, so you can work on personal letters without uploading them to an online AI service.']
 if(parts.length)body.push((f.planning?'Planned parts':'What’s included')+'\n'+parts.map(v=>'• '+v).join('\n'))
 body.push('We reuse working computer parts to give each PC a second life. We’ll show you how to get started. Message Tech Revival to arrange delivery and setup.')
 return {title,description:body.join('\n\n')}
}
function listingEditor(){
 const el=id=>document.getElementById(id),val=id=>el(id).value.trim()
 const selector=el('advertMode')
 const buildPrice=el('price').defaultValue||''
 el('price').readOnly=!!buildPrice
 el('discountUnit').onchange=()=>{el('discount').value='';refresh()}
 const fields=['title','price','description','included','area','runChoice']
 let mode='pc'
 const drafts={service:{title:selector.dataset.title,price:'',description:selector.dataset.description,included:'',area:'',runChoice:''}}
 let roundCut=0
 const settings=()=>mode==='pc'?{audience:val('audience')||'home',tone:val('tone')||'friendly',accessories:val('accessories').trim(),warranty:val('warranty').trim(),subscription:!!el('subscription').checked}:{}
 const suggestion=(text)=>{
  el('suggestion').hidden=false
  el('intro').value=text
  el('aiStatus').textContent='Review before applying. Check all claims against this build.'
 }
 el('templateIntro').onclick=()=>{
  const {audience,tone}=settings()
  const task={home:'turn a few notes into a family invitation or draft a reply to a letter',student:'organise revision notes and practise explaining a tricky topic',business:'draft customer replies and turn meeting notes into a checklist',retirement:'make sense of a long letter or write a message to family'}[audience]
  suggestion({friendly:'Need a hand with everyday writing? Use this upcycled PC to '+task+'.',professional:'This upcycled desktop uses local AI to help you '+task+'.',premium:'A personal writing assistant on your own desktop. Use it to '+task+'.'}[tone])
 }
 let prior,applied
 el('applyIntro').onclick=()=>{
  if(!val('intro'))return
  prior=el('description').value
  applied=val('intro')+prior.slice(prior.split(/\n\s*\n/)[0].length)
  el('description').value=applied
  refresh()
  el('aiStatus').textContent='Opening updated. Review the preview and save when ready.'
 }
 el('undoIntro').onclick=()=>{
  if(!applied||el('description').value!==applied){el('aiStatus').textContent='No unchanged rewrite to undo.';return}
  el('description').value=prior
  applied=null;refresh();el('aiStatus').textContent='Previous opening restored.'
 }
 el('aiIntro').onclick=async()=>{
  const btn=el('aiIntro'),{audience,tone}=settings()
  btn.disabled=true;el('aiStatus').textContent='Waiting for local Gemma on .169…'
  try{
   const r=await fetch('/api/builds/edit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:save.dataset.build,revision:rev,advertIntro:{audience,tone}})})
   const data=await r.json()
   if(!r.ok||!data.intro)throw Error(data.error||'No suggestion')
   if(mode==='pc'&&audience===settings().audience&&tone===settings().tone)suggestion(data.intro)
   else el('aiStatus').textContent='Settings changed. Request a new opening.'
  }catch(e){el('aiStatus').textContent='Local AI unavailable. Use Suggest opening or try again. '+e.message}
  finally{btn.disabled=false}
 }
 el('roundPrice').onclick=()=>{
  if(!roundCut)return
  el('discountUnit').value='GBP'
  el('discount').value=(roundCut/100).toFixed(2)
  refresh()
 }
 el('freshCopy').onclick=()=>{
  prior=el('description').value
  applied=el('description').defaultValue
  el('description').value=applied
  el('suggestion').hidden=false
  el('intro').value=applied.split(/\n\s*\n/)[0]
  refresh()
  el('aiStatus').textContent='Build description refreshed. Use Undo rewrite to restore your wording before saving.'
 }
 function refresh(){
  const info=el('advertRunInfo')
  if(info)info.textContent=el('runChoice').selectedOptions?.[0]?.dataset.info||'No benchmark selected.'
  const selected=el('runChoice').selectedOptions[0]
  el('cardState').textContent=!val('runChoice')?'No writing benchmark selected.':
    selected?.dataset.scores==='yes'?'Published scores included below the price.':
    'No unique model card available. Check the model ID and HedgeDoc tags.'
  const pc=mode==='pc'
  const base=pc&&buildPrice?buildPrice:val('price')
  const pennies=Math.round(Number(base)*100)
  const amount=pc?val('discount'):''
  const points=Math.round(Number(amount)*100)
  const percent=el('discountUnit').value!=='GBP'
  const cut=percent?Math.floor((pennies*points+5000)/10000):points
  const invalid=(!pc&&!el('price').validity.valid)||pc&&(!el('price').validity.valid||!el('discount').validity.valid||
    (base&&(!/^\d{1,7}(?:\.\d{1,2})?$/.test(base)||pennies<1))||
    (amount&&(!/^\d{1,7}(?:\.\d{1,2})?$/.test(amount)||points<0||
    (percent&&points>=10000)||(points>0&&cut>=pennies))))
  for(const id of ['copyAll','copyDesc','saveAdvert'])el(id).disabled=!!invalid
  const rounded=Math.floor((pennies-cut+100)/1000)*1000-100
  roundCut=pc&&!invalid&&rounded>0&&rounded<pennies-cut?pennies-rounded:0
  el('roundPrice').hidden=!roundCut
  el('roundPrice').textContent=roundCut?'Round down to £'+rounded/100+' (replaces discount)':''
  const money=n=>'£'+(n/100).toFixed(2)
  el('saleTotal').textContent=invalid?'Check the price and discount. The final price must be at least £0.01.':
    pennies?'Advert price '+money(pennies-cut)+(cut?' · Discount '+money(cut):''):'No price set'
  if(invalid){el('preview').value='';el('status').textContent='Check the price and discount.';return ''}
  const price=pc?(pennies?'Price '+money(pennies-cut):'Message for a price.'):el('price').validity.valid&&Number(val('price'))>0?(mode==='pc'?'Price £':'Service fee £')+Number(val('price')).toFixed(2):(mode==='pc'?'Message for a price.':'')
  const m=settings()
  const desc=[price,val('runChoice'),val('description'),m.subscription?'No monthly subscription is needed for the supplied local AI.':'',m.accessories?'Accessories included – '+m.accessories:'',m.warranty?'Warranty – '+m.warranty:'',val('included'),'Delivery and setup only'+(val('area')?' in '+val('area'):'')+'. No collection.'].filter(Boolean).join('\n\n')
  el('preview').value=[val('title'),desc].filter(Boolean).join('\n\n')
  el('status').textContent=''
  return desc
 }
 selector.onchange=()=>{
  drafts[mode]=Object.fromEntries(fields.map(id=>[id,el(id).value]))
  mode=selector.value
  for(const id of fields)el(id).value=drafts[mode][id]
  el('priceLabel').textContent=mode==='pc'?(buildPrice?'Build price (£)':'Computer price (£)'):'Service fee (£, optional)'
  el('discountBox').hidden=mode!=='pc'
  el('price').readOnly=mode==='pc'&&!!buildPrice
  el('marketing').hidden=mode!=='pc'
  el('saleNote').hidden=mode!=='pc'
  refresh()
 }
 el('runChoice').onchange=refresh
 document.addEventListener('input',refresh)
 refresh()
 async function copy(value){
  const box=el('preview'),full=box.value
  try{await navigator.clipboard.writeText(value)}
  catch{
   box.value=value;box.focus();box.select()
   let ok=false
   try{ok=document.execCommand('copy')}catch{}
   if(!ok){el('status').textContent='Press Ctrl+C or Cmd+C to copy the selection. The full preview returns when you leave the box.';box.onblur=refresh;return}
   box.value=full
  }
  el('status').textContent='Copied'
 }
 el('copyTitle').onclick=()=>copy(val('title'))
 el('copyDesc').onclick=()=>copy(refresh())
 el('copyAll').onclick=()=>{refresh();copy(val('preview'))}
 const save=el('saveAdvert')
 const saved=JSON.parse(save.dataset.record||'{"number":0}')
 let rev=save.dataset.revision,writing=false
 const readDraft=()=>({mode,marketing:settings(),...Object.fromEntries(fields.map(k=>[k,el(k).value])),discount:mode==='pc'?val('discount'):'',discountUnit:mode==='pc'?val('discountUnit'):'percent',preview:el('preview').value})
 if(saved.draft){
  const x=saved.draft
  if(x.marketing){
   for(const k of ['audience','tone','accessories','warranty'])el(k).value=x.marketing[k]||''
   el('subscription').checked=!!x.marketing.subscription
  }
  if(x.mode==='service'){selector.value='service';selector.onchange()}
  for(const k of fields)el(k).value=x[k]
  const choice=el('runChoice')
  if(x.runChoice&&!choice.value){
   const matches=[...choice.options].filter(o=>!o.disabled&&o.dataset.timing===x.runChoice)
   choice.value=matches.length===1?matches[0].value:''
   if(!choice.value)el('revisionInfo').textContent+=' Select the writing benchmark again. The saved result is unavailable or ambiguous.'
  }
  if(mode==='pc'&&buildPrice)el('price').value=buildPrice
  if(mode==='pc'&&saved.wasLive&&!buildPrice)el('price').value=''
  el('discountUnit').value=x.discountUnit
  el('discount').value=x.discount
  refresh()
  if(el('preview').value!==x.preview)el('revisionInfo').textContent+=' The current preview differs from the saved copy. Review price and benchmark before saving.'
 }
 save.onclick=async()=>{
  if(writing)return
  refresh()
  if(el('copyAll').disabled)return
  const advert=readDraft()
  if(!advert.title.trim()||!advert.description.trim()){el('status').textContent='Enter a title and description.';return}
  writing=true;save.disabled=true;el('status').textContent='Saving to HedgeDoc…'
  try{
   const body=JSON.stringify({id:save.dataset.build,revision:rev,advert})
   if(new TextEncoder().encode(body).length>32768)throw Error('Shorten the description before saving.')
   const r=await fetch('/api/builds/edit',{method:'POST',headers:{'content-type':'application/json'},body})
   const data=await r.json()
   if(!r.ok||!data.revision||!data.number)throw Error(data.error||'Save unconfirmed. Check your login and build.')
   rev=data.revision
   el('revisionInfo').textContent='HedgeDoc · Advert Rev '+data.number
   el('status').textContent=JSON.stringify(readDraft())!==JSON.stringify(advert)?'Earlier draft saved. Save again for your latest edits.':data.unchanged?'Already saved.':'Saved to build.'
  }catch(e){el('status').textContent=e.message+' Your draft is still here. Copy it before reloading.'}
  finally{writing=false;save.disabled=el('copyAll').disabled}
 }

}
module.exports.marketplace=(f,header='<a href="/?mode=builds">← SpecDoc Builds</a>')=>{
 const d=computerCopy(f),service=listingCopy({...f,times:{}})
 const options=(f.choices||[]).filter(row=>row.verified).map((row,i)=>{
  const sentence=listingCopy({times:row.times}).description.split('\n\n').find(p=>p.startsWith('With the AI already running,'))||''
  const value=sentence?(row.cardTiming||sentence):''
  const info=[row.label,row.first>0?'First output '+row.first+' s':'',row.follow>0?'Typical start '+row.follow+' s':''].filter(Boolean).join(' · ')
  return '<option data-timing="'+esc(row.timing||sentence)+'" data-scores="'+(row.card?'yes':'no')+'" data-info="'+esc(info)+'" value="'+esc(value)+'"'+(!value?' disabled':i===0&&row.verified?' selected':'')+'>'+esc(row.label)+'</option>'
 }).join('')
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tech Revival advert · SpecDoc</title>
 <link rel="stylesheet" href="/assets/ui.css"><link rel="stylesheet" href="/assets/board.css">
 <style>
 .readonly-badge{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;background:var(--success-soft);color:var(--success);font-size:12px}
 .advert-grid,.advert-grid .pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
 .advert-grid section{background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:18px;min-width:0}
 .advert-grid h2{font-size:19px;margin:0 0 14px}
 .advert-grid label{display:block;font-weight:600}
 .advert-grid input:not([type=checkbox]),.advert-grid textarea,.advert-grid select{width:100%;font-weight:400;border:1px solid var(--border);background:var(--surface);color:var(--text);border-radius:6px;padding:9px;margin:5px 0 12px}
 .advert-grid textarea{resize:vertical}
 .advert-grid button{margin:0 3px 6px 0}
 .advert-grid #preview{min-height:32em;background:var(--canvas)}
 #marketing{background:var(--canvas);padding:14px;border-radius:8px;margin:12px 0}
 #marketing button,#roundPrice{margin:6px 3px 6px 0}
 #copyAll,#saveAdvert{color:var(--accent);background:var(--accent-soft);font-weight:600}
 .advert-notice{padding:12px;background:var(--warning-soft);color:var(--warning);margin:14px 0;border-radius:6px}
 .advert-grid output{display:block;color:var(--muted)}
 @media(max-width:820px){.advert-grid,.advert-grid .pair{grid-template-columns:minmax(0,1fr)}}
 </style></head><body class="board-page">${header}
 <main><div class="page-heading"><div><h1>Tech Revival advert</h1>
 <p class="context">Save to build adds a revision to the private HedgeDoc note. Reopen this advert to edit the latest revision. Saving does not publish the listing.</p></div></div>
 <aside class="advert-notice">Review the writing samples before sharing results. Check the price and confirm the fitted parts before sharing. Enter the delivery area and agree what support covers. <details><summary>Private test details</summary><span id="advertRunInfo">No benchmark selected.</span></details></aside>
 <div class="advert-grid"><section><h2>Seller details</h2>
 <label>Advert type<select id="advertMode" data-title="${esc(service.title)}" data-description="${esc(service.description)}" style="display:block;width:100%;padding:9px;margin:6px 0 12px"><option value="pc">Computer for sale</option><option value="service">Setup and support only</option></select></label>
 <p id="saleNote">${f.livePrice&&f.missingPrices?'<strong>Incomplete build. '+esc(String(f.missingPrices))+' part(s) missing GBP prices.</strong> '+(f.price?'Using the known subtotal of £'+esc(f.price)+' including labour and overhead. Verify before sharing.':'No priced subtotal yet.'):f.livePrice&&f.price?'Live estimate from saved build allocations and current inventory, including labour and overhead.':f.liveUnavailable&&f.price?'Live estimate unavailable. Using saved target sale price. Verify before sharing.':f.price?'Price from the build’s target sale price.':'No confirmed target sale price. Enter a price or leave blank for enquiries.'} Check the parts against the latest build. Edits here leave the build unchanged.</p><label>Listing title<input id="title" value="${esc(d.title)}"></label>
 <div class="pair"><label><span id="priceLabel">${f.price?'Build price (£)':'Computer price (£)'}</span><input id="price" type="number" min="0.01" step="0.01" placeholder="Leave blank for quotes" value="${esc(f.price||'')}"></label><label>Delivery and setup area<input id="area" placeholder="Towns covered"></label></div>
<div id="discountBox"><div class="pair">
 <label>Discount<input type="number" id="discount" min="0" step="0.01" placeholder="0"></label>
 <label>Discount type<select id="discountUnit" style="display:block;width:100%;padding:9px;margin-top:5px"><option value="percent">Percentage (%)</option><option value="GBP">Amount (£)</option></select></label></div>
 <strong id="saleTotal" aria-live="polite"></strong> <button id="roundPrice" hidden></button><p>Only the final price appears in the listing. Changing the discount type clears the discount.</p></div>
  <div id="marketing">
 <h2>Marketing copy</h2>
 <div class="pair"><label>Audience<select id="audience"><option value="home">Home</option><option value="student">Students</option><option value="business">Small business</option><option value="retirement">Retirement</option></select></label>
 <label>Tone<select id="tone"><option value="friendly">Friendly</option><option value="professional">Professional</option><option value="premium">Premium</option></select></label></div>
 <p>Review a new opening paragraph before replacing the first paragraph of your description. Local Gemma receives only the selected audience and tone with a standard writing brief.</p>
 <button id="freshCopy">Use new build description</button> <button id="templateIntro">Suggest opening</button> <button id="aiIntro">Rewrite with local AI</button>
 <p id="aiStatus" role="status"></p><div id="suggestion" hidden><label>Suggested opening<textarea id="intro" rows="4" maxlength="480"></textarea></label>
 <button id="applyIntro">Use opening</button> <button id="undoIntro">Undo rewrite</button></div>
 <label>Included accessories<input id="accessories" maxlength="500" placeholder="List only supplied items"></label>
 <label>Warranty terms<input id="warranty" maxlength="500" placeholder="Leave blank if unconfirmed"></label>
 <label><input type="checkbox" style="width:auto" id="subscription"> Confirm no monthly subscription is required for the supplied local AI</label>
 </div>
<label>Optional support terms<input id="included" placeholder="What is included"></label>
 <label>Writing benchmark for this advert<select style="display:block;width:100%;padding:9px;margin:6px 0" id="runChoice"><option value="">No benchmark</option>${options}</select></label>
 <small>Last scanned GPU: ${esc(f.gpu||'unknown')}. Newest runs first. Check the installed card before sharing. Only matching graphics cards are shown. Greyed-out runs have no eligible writing sample.</small>
 <label>Description<textarea id="description" rows="14">${esc(d.description)}</textarea></label></section>
 <section><h2>Customer preview</h2><small id="cardState" role="status"></small><textarea readonly aria-label="Customer preview" id="preview" rows="23"></textarea>
 <button id="copyAll">Copy listing</button><button id="copyTitle">Copy title</button><button id="copyDesc">Copy description</button><p id="revisionInfo">HedgeDoc · ${f.advertRecord?.number?'Advert Rev '+esc(f.advertRecord.number):'New advert'}</p><button id="saveAdvert" data-build="${esc(f.buildId)}" data-revision="${esc(f.buildRevision)}" data-record="${esc(JSON.stringify(f.advertRecord||{number:0}))}">Save to build as new revision</button> <output id="status" aria-live="polite"></output></section></div></main>
 <script>(${listingEditor.toString()})()</script></html>`
}

module.exports.benchmarks=(()=>{
'use strict'
const benchHosts=['192.168.1.169','192.168.1.185']
const latest=new Map()
const num=(x,n=2)=>Number.isFinite(x)?+x.toFixed(n):null
function stats(j){
 const samples=j.samples
 function series(k){return samples.map(x=>x[k]).filter(Number.isFinite).sort((a,b)=>a-b)}
 function mean(k){const a=series(k);return a.length?num(a.reduce((s,x)=>s+x,0)/a.length):null}
 function percentile(k,p){const a=series(k);return a.length?num(a[Math.ceil(p*a.length)-1],3):null}
 return {requests:samples.length,tokens:series('tokens').length===samples.length?samples.reduce((v,x)=>v+x.tokens,0):null,
  prefill:mean('prefill'),decode:mean('decode'),ttft:percentile('ttft',.5),p95:percentile('ttft',.95),latency:percentile('duration',.95),
  estimated:samples.some(x=>x.decode&&!x.serverRate)}
}
function snapshot(j){
 const {proc,samples,timer,rev,saving,...info}=j
 return {...info,metrics:stats(j),history:samples.slice(-60).map(x=>x.decode)}
}
function receive(j,e){
 if(j.state!=='running')return
 switch(e.event){
 case 'gpu':
  if(!Array.isArray(e.rows)||!e.rows.length)throw Error('Missing GPU samples')
  for(const g of e.rows){
   if(!Number.isFinite(g.temp))throw Error('Invalid GPU temperature')
   const prev=j.gpus.find(x=>x.index===g.index)
   const peak=k=>Math.max(prev?.['peak'+k]||0,g[k]||0)||null
   const row={...g,peaktemp:peak('temp'),peakused:peak('used'),peakpower:peak('power')}
   if(prev)Object.assign(prev,row);else j.gpus.push(row)
   if(g.temp>=80)throw Error('Stopped at the 80 °C GPU temperature limit.')
  }
  break
 case 'warning':j.warnings.push(e.message);break
 case 'disks':j.disks=e.rows;break
 case 'storage':
  for(const x of e.rows){
   const d=j.disks.find(d=>d.device===x.device&&d.serial===x.serial&&x.serial)
   if(d)Object.assign(d,{read:x.read,write:x.write,iops:x.iops,mount:x.mount,error:x.error})
   else j.warnings.push('Could not verify serial for '+x.device)
  }
  if(!e.rows.length)j.warnings.push('No eligible writable drive found')
  break
 case 'stage':j.stage=e.label;break
 case 'model':j.model=e.model;j.port=e.port;j.ready=e.ready;j.stage='First request';break
 case 'warm':j.mount=e.mount;j.first=e.first;j.warm=e.warm;j.stage='Sustained inference';j.warmAt=Date.now();break
 case 'sample':j.elapsed=e.seconds;j.samples.push(e.result);break
 case 'writing':{
  if(!['Invitation','Essay'].includes(e.name)||typeof e.text!=='string'||!Number.isFinite(e.duration)||e.duration<=0)throw Error('Invalid writing result')
  const words=(e.text.match(/[\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*/gu)||[]).length
  const status=e.truncated?'Preview shortened':e.finish!=='stop'||!words?'Incomplete':e.name==='Essay'&&words!==500?'Off target':e.name==='Invitation'&&![/garden/i,/party/i,/saturday/i,/\b(?:3|three)(?:pm)?\b/i,/chair/i].every(re=>re.test(e.text))?'Check details':'Complete'
  j.writing??=[]
  j.writing.push({...e,words,status})
  break
 }
 case 'done':
  if(!j.samples.length||!j.gpus.length)throw Error('No complete samples')
  j.elapsed=e.elapsed;j.state='complete';j.stage=e.limit?'Request limit reached':'Complete';break
 case 'error':throw Error(e.message)
 default:throw Error('Unexpected response from benchmark')
 }
}
function begin(opts,launch=require('node:child_process').spawn){
 const {ip,seconds,tokens,port,disk,build}=opts
 if(!benchHosts.includes(ip)||![60,180,600].includes(seconds)||![64,128,256].includes(tokens)||![0,8080,8081].includes(port)||typeof disk!=='boolean')throw Error('Invalid host or workload')
 const prev=latest.get(ip)
 if(prev?.state==='running'||prev?.saving)throw Error('Host already busy')
 const j={ip,seconds,tokens,port,disk,id:require('crypto').randomUUID(),build:build?.id,title:build?.title,rev:build?.rev,started:new Date().toISOString(),state:'running',stage:'Opening SSH',gpus:[],disks:[],warnings:[],samples:[]}
 const source="DISK_SOURCE=\"import os, sys, tempfile, json, mmap, subprocess, time, stat, signal, re\\nunit=1024*1024\\nblocks=256\\ndef stop(reason):\\n    raise ValueError(reason)\\ndef identify(root):\\n    info=os.stat(root)\\n    path='/sys/dev/block/%s:%s'%(os.major(info.st_dev),os.minor(info.st_dev))\\n    if not os.path.isdir(path):\\n        stop('Not a local device')\\n    source='/dev/'+os.path.basename(os.path.realpath(path))\\n    devices=subprocess.check_output(['lsblk','-snr','-o','NAME,TYPE',source],text=True,timeout=3)\\n    disks={s.split()[0] for s in devices.splitlines() if s.endswith(' disk')}\\n    if len(disks)!=1:\\n        stop('Multiple or unknown backing drives')\\n    disk=disks.pop()\\n    ctrl=re.fullmatch(r'(nvme[0-9]+)n[0-9]+',disk)\\n    serial=''\\n    if ctrl:\\n        with open('/sys/class/nvme/'+ctrl.group(1)+'/serial') as f:\\n            serial=f.read().strip()\\n        if not serial:\\n            stop('Missing controller serial')\\n    elif re.fullmatch('sd[a-z]+',disk):\\n        row=json.loads(subprocess.check_output(['lsblk','-Jd','-o','TRAN,SERIAL','/dev/'+disk],text=True,timeout=3))['blockdevices'][0]\\n        if row.get('tran') in ('sata','ata'):\\n            serial=(row.get('serial') or '').strip()\\n    return disk,serial,info\\nimport ctypes as c\\ndef cuda_transfer(fd,size,index,source):\\n    if size<=0:\\n        stop('Empty weights file')\\n    try:\\n        cuda=c.CDLL('libcuda.so.1')\\n    except OSError:\\n        stop('NVIDIA driver not found on target')\\n    def call(name,*args):\\n        rc=getattr(cuda,name)(*args)\\n        if rc:\\n            stop('CUDA '+name+' failed ('+str(rc)+'). Check GPU index, driver and free VRAM.')\\n    call('cuInit',0)\\n    import hashlib\\n    indexes=str(index).split(',')\\n    if len(indexes) not in (1,2) or len(set(indexes))!=len(indexes) or any(not re.fullmatch(r'0|[1-9][0-9]?',i) for i in indexes):\\n        stop('Use GPU 0 or a pair such as 0,1')\\n    chunk=8*unit\\n    cut=((size+2*chunk-1)//(2*chunk))*chunk\\n    if len(indexes)==2 and cut>=size:\\n        stop('File too small for split transfer')\\n    parts=[]\\n    try:\\n        for i,ordinal in enumerate(indexes):\\n            dev=c.c_int()\\n            call('cuDeviceGet',c.byref(dev),int(ordinal))\\n            name=c.create_string_buffer(128)\\n            uuid=c.create_string_buffer(16)\\n            call('cuDeviceGetName',name,len(name),dev)\\n            call('cuDeviceGetUuid',uuid,dev)\\n            ctx=c.c_void_p()\\n            ptr=c.c_uint64()\\n            first=0 if not i else cut\\n            last=size if len(indexes)==1 or i else cut\\n            call('cuDevicePrimaryCtxRetain',c.byref(ctx),dev)\\n            parts.append((ctx,dev,ptr,first,last,uuid.raw.hex(),name.value.decode('ascii','replace')))\\n            call('cuCtxSetCurrent',ctx)\\n            free,total=c.c_size_t(),c.c_size_t()\\n            call('cuMemGetInfo_v2',c.byref(free),c.byref(total))\\n            if last-first+max(1024*unit,total.value//8)>free.value:\\n                stop('Insufficient free VRAM on GPU '+ordinal+' with safety margin.')\\n            call('cuMemAlloc_v2',c.byref(ptr),c.c_size_t(last-first))\\n            call('cuCtxSynchronize')\\n        with mmap.mmap(-1,chunk) as buf:\\n            buf[:]=bytes(chunk)\\n            addr=c.c_void_p(c.addressof(c.c_char.from_buffer(buf)))\\n            start=time.perf_counter_ns()\\n            for ctx,dev,ptr,first,last,uid,label in parts:\\n                call('cuCtxSetCurrent',ctx)\\n                for offset in range(first,last,chunk):\\n                    n=os.preadv(fd,[buf],offset)\\n                    if n!=min(chunk,last-offset):\\n                        stop('Weights file changed or short read')\\n                    call('cuMemcpyHtoD_v2',c.c_uint64(ptr.value+offset-first),addr,c.c_size_t(n))\\n                call('cuCtxSynchronize')\\n            elapsed=(time.perf_counter_ns()-start)/1e9\\n        names=' + '.join(re.sub('[^a-zA-Z0-9 ._()+-]',' ',p[6]).strip()[:55] for p in parts)\\n        key=parts[0][5] if len(parts)==1 else hashlib.sha256(':'.join(p[5] for p in parts).encode()).hexdigest()[:32]\\n        return dict(gpuName=names,gpuKey=key,gpuBytes=size,gpuSecs=max(0.000001,round(elapsed,6)),gpuSource=source)\\n    finally:\\n        for ctx,dev,ptr,*_ in reversed(parts):\\n            cuda.cuCtxSetCurrent(ctx)\\n            if ptr.value:\\n                cuda.cuMemFree_v2(ptr)\\n            cuda.cuCtxSetCurrent(None)\\n            release=getattr(cuda,'cuDevicePrimaryCtxRelease_v2',None) or cuda.cuDevicePrimaryCtxRelease\\n            release(dev)\\ndef weight_file(path,index):\\n    import hashlib\\n    if not os.path.isabs(path) or not path.lower().endswith(('.gguf','.safetensors')) or not stat.S_ISREG(os.lstat(path).st_mode):\\n        stop('Choose an absolute path to a regular GGUF or safetensors file')\\n    disk,sn,info=identify(path)\\n    if not sn:\\n        stop('Weights must be on a single SATA or NVMe drive')\\n    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_DIRECT)\\n    try:\\n        st=os.fstat(fd)\\n        if not stat.S_ISREG(st.st_mode) or not os.path.samestat(st,info):\\n            stop('File changed. Try again.')\\n        with mmap.mmap(-1,4096) as buf:\\n            n=os.preadv(fd,[buf],0)\\n            if n<16 or (buf[:4]!=b'GGUF' if path.lower().endswith('.gguf') else (buf[8:9]!=b'{' or not 2<=int.from_bytes(buf[:8],'little')<st.st_size-8)):\\n                stop('Unrecognised weight file header')\\n        label=re.sub('[^a-zA-Z0-9 ._()+-]',' ',os.path.basename(path))[:120]\\n        out=cuda_transfer(fd,st.st_size,index,label)\\n        digest=hashlib.sha256()\\n        with mmap.mmap(-1,8*unit) as buf:\\n            for offset in range(0,st.st_size,len(buf)):\\n                n=os.preadv(fd,[buf],offset)\\n                if n!=min(len(buf),st.st_size-offset):\\n                    stop('File changed during verification')\\n                digest.update(memoryview(buf)[:n])\\n        if os.fstat(fd).st_mtime_ns!=st.st_mtime_ns:\\n            stop('File changed during transfer')\\n        return dict(out,device=disk,serial=sn,gpuSample=digest.hexdigest())\\n    finally:\\n        os.close(fd)\\n\\ndef measure(root,disk,serial):\\n    actual,sn,info=identify(root)\\n    if (actual,sn)!=(disk,serial):\\n        stop('Backing device changed')\\n    free=os.statvfs(root)\\n    if free.f_bavail*free.f_frsize<2*1024*unit:\\n        stop('Less than 2 GiB available')\\n    import fcntl\\n    with tempfile.TemporaryFile(dir=root,buffering=0) as f, mmap.mmap(-1,unit) as buf:\\n        fd=f.fileno()\\n        if not stat.S_ISREG(os.fstat(fd).st_mode) or os.fstat(fd).st_dev!=info.st_dev:\\n            stop('Temporary file check failed')\\n        fcntl.fcntl(fd,fcntl.F_SETFL,fcntl.fcntl(fd,fcntl.F_GETFL)|os.O_DIRECT)\\n        buf[:]=os.urandom(unit)\\n        start=time.monotonic()\\n        for i in range(blocks):\\n            if os.pwritev(fd,[buf],i*unit)!=unit:\\n                stop('Short write')\\n        os.fdatasync(fd)\\n        split=time.monotonic()\\n        for i in range(blocks):\\n            if os.preadv(fd,[buf],i*unit)!=unit:\\n                stop('Short read')\\n        end=time.monotonic()\\n        iops=None\\n        if disk.startswith('nvme'):\\n            import random\\n            offsets=random.Random(42).sample(range(blocks*unit//4096),4096)\\n            with mmap.mmap(-1,4096) as small:\\n                then=time.monotonic()\\n                for j,offset in enumerate(offsets):\\n                    if os.preadv(fd,[small],offset*4096)!=4096:\\n                        break\\n                    if j%64==63 and time.monotonic()-then>2:\\n                        break\\n                else:\\n                    iops=round(len(offsets)/(time.monotonic()-then))\\n\\n        gpu={}\\n        if sys.argv[1]=='sample' and serial:\\n            try:\\n                gpu=cuda_transfer(fd,blocks*unit,sys.argv[2],'Synthetic 256 MiB')\\n                gpu['gpuSample']='synthetic256'\\n            except (ValueError,OSError,AttributeError) as e:\\n                gpu={'gpuError':str(e)[:120]}\\n    size=blocks*unit/1000000\\n    return dict(**gpu,device=disk,serial=serial,mount=root,iops=iops,read=round(size/(end-split),1),write=round(size/(split-start),1))\\ndef candidates(lines,live):\\n    seen=set()\\n    for line in lines:\\n        fields=line.split()\\n        if len(fields)<10 or fields[3]!='/' or 'rw' not in fields[5].split(','):\\n            continue\\n        fstype=line.split(' - ',1)[-1].split()[0]\\n        if fstype not in ('ext4','ext3','xfs','f2fs'):\\n            continue\\n        mount=re.sub(r'\\\\\\\\([0-7]{3})',lambda m:chr(int(m[1],8)),fields[4])\\n        if mount.startswith(('/boot','/snap/','/proc/','/sys/','/dev/','/run/')) or any(c in mount for c in '|\\\\n\\\\r'):\\n            continue\\n        for root in (['/var/tmp'] if mount=='/' else [os.path.join(mount,'.specdoc-benchmark'),mount]):\\n            if root in seen or not os.path.isdir(root) or os.path.islink(root):\\n                continue\\n            seen.add(root)\\n            try:\\n                disk,serial,info=identify(root)\\n                if fields[2]!='%d:%d'%(os.major(info.st_dev),os.minor(info.st_dev)):\\n                    continue\\n                if disk.startswith('sd') and root!='/var/tmp':\\n                    continue\\n                if not serial and (live or root!='/var/tmp'):\\n                    continue\\n                yield root,disk,serial\\n            except (OSError,ValueError,subprocess.SubprocessError):\\n                continue\\ndef run(lines,live):\\n    results={}\\n    def alarm(*_):\\n        raise TimeoutError()\\n    signal.signal(signal.SIGALRM,alarm)\\n    deadline=time.monotonic()+65\\n    for root,disk,serial in candidates(lines,live):\\n        key=serial or disk\\n        if key in results and 'error' not in results[key]:\\n            continue\\n        if len(results)>=12 and key not in results:\\n            break\\n        item=dict(device=disk,serial=serial,mount=root)\\n        results[key]=item\\n        try:\\n            if not os.access(root,os.W_OK|os.X_OK):\\n                stop('No write permission on '+root)\\n            remaining=int(deadline-time.monotonic())\\n            if remaining<1:\\n                raise TimeoutError()\\n            signal.alarm(min(22,remaining))\\n            results[key]=measure(root,disk,serial)\\n        except TimeoutError:\\n            item['error']='Drive test timed out'\\n        except ValueError as e:\\n            item['error']=str(e)\\n        except (OSError,subprocess.SubprocessError):\\n            item['error']='Cannot use temporary direct I/O at '+root\\n        finally:\\n            signal.alarm(0)\\n    return list(results.values())\\nif __name__=='__main__':\\n    if sys.argv[1]=='weights':\\n        try:\\n            print(json.dumps(weight_file(json.loads(sys.stdin.readline()),sys.argv[2])))\\n        except ValueError as e:\\n            print(json.dumps(dict(error=str(e)[:150])))\\n        except (OSError,AttributeError,subprocess.SubprocessError):\\n            print(json.dumps(dict(error='Check weight file path, permissions, direct I/O and NVIDIA driver')))\\n    else:\\n        with open('/proc/self/mountinfo') as mounts:\\n            print(json.dumps(run(mounts,sys.argv[1]!='build')))\\n\"\n\"\"\"SpecDoc localhost llama.cpp load test. Run through the board's pinned SSH connection.\"\"\"\nimport sys,json,time,os,threading,http.client,subprocess,statistics,math,signal,csv\nclock=time.monotonic\nlock=threading.Lock()\ndef emit(**data):\n    with lock:\n        print(json.dumps(data,allow_nan=False),flush=True)\ndef stop(message):\n    emit(event='error',message=message)\n    os._exit(2)\ndef guard():\n    os.read(0,1)\n    os._exit(3)\ndef gpu_ids():\n    try:\n        text=subprocess.check_output(['nvidia-smi','--query-gpu=index,serial,uuid','--format=csv,noheader,nounits'],text=True,timeout=6,stderr=subprocess.DEVNULL)\n        return {i:dict(serial=sn if sn.isalnum() else '',uuid=u if u.startswith('GPU-') else '') for i,sn,u in csv.reader(text.splitlines(),skipinitialspace=True)}\n    except Exception:return {}\ndef gpu():\n    fields='index,name,temperature.gpu,memory.used,memory.total,utilization.gpu,power.draw'\n    text=subprocess.check_output(['nvidia-smi','--query-gpu='+fields,'--format=csv,noheader,nounits'],text=True,timeout=6,stderr=subprocess.DEVNULL)\n    def num(v):\n        try:\n            n=float(v)\n            return n if math.isfinite(n) else None\n        except ValueError:return None\n    rows=[]\n    for row in csv.reader(text.splitlines(),skipinitialspace=True):\n        index,name,temp,used,total,util,power=row\n        if num(temp) is None:raise ValueError('Missing GPU temperature')\n        rows.append(dict(index=index,name=name,temp=num(temp),used=num(used),total=num(total),util=num(util),power=num(power)))\n    if not rows:raise ValueError('No GPU')\n    return rows\ndef monitor():\n    while True:\n        try:rows=gpu()\n        except Exception:stop('GPU telemetry unavailable. Check nvidia-smi on the target.')\n        emit(event='gpu',rows=rows)\n        if any(x['temp']>=80 for x in rows):stop('Stopped at the 80 \u00b0C GPU temperature limit.')\n        time.sleep(4)\ndef endpoint(port,path,timeout,body=None):\n    c=http.client.HTTPConnection('127.0.0.1',port,timeout=timeout)\n    c.request('POST' if body else 'GET',path,body=json.dumps(body) if body else None,headers={'Content-Type':'application/json','Connection':'close'})\n    return c,c.getresponse()\ndef model_at(port):\n    c,r=endpoint(port,'/v1/models',120)\n    try:\n        if r.status!=200:raise ValueError('models HTTP '+str(r.status))\n        models=json.loads(r.read(524288)).get('data',[])\n        if len(models)!=1 or not models[0].get('id'):raise ValueError('Expected one served model')\n        return str(models[0]['id'])\n    finally:c.close()\ndef positive(n):\n    return n if type(n) in (int,float) and math.isfinite(n) and n>0 else None\ndef request(port,model,i,tokens,writing=None):\n    prompt='Run '+str(i)+'. Write a numbered list of 80 distinct practical software testing tips, each in one sentence. Start immediately.'\n    output=[];reason=None;reason_chars=0\n    if writing:prompt=writing\n    payload=dict(model=model,messages=[dict(role='user',content=prompt)],temperature=0,max_tokens=tokens,stream=True,stream_options={'include_usage':True})\n    if writing:payload['chat_template_kwargs']=dict(enable_thinking=False)\n    start=clock()\n    c,r=endpoint(port,'/v1/chat/completions',600 if writing else 150,payload)\n    first=None;timing={};usage={};done=False;finish=False\n    try:\n        if r.status!=200:raise ValueError('Chat HTTP '+str(r.status))\n        if 'text/event-stream' not in (r.getheader('Content-Type') or ''):raise ValueError('Streaming unavailable. Check the llama.cpp port.')\n        for raw in r:\n            if not raw.startswith(b'data:'):continue\n            line=raw[5:].strip()\n            if line==b'[DONE]':\n                done=True\n                break\n            obj=json.loads(line)\n            if obj.get('error'):raise ValueError('Inference server returned a stream error')\n            timing.update(obj.get('timings') or {})\n            usage.update(obj.get('usage') or {})\n            for choice in obj.get('choices') or []:\n                delta=choice.get('delta') or {}\n                if first is None and (delta.get('content') or delta.get('reasoning_content')):first=clock()\n                if writing:\n                    if isinstance(delta.get('content'),str):output.append(delta['content'])\n                    if isinstance(delta.get('reasoning_content'),str):reason_chars+=len(delta['reasoning_content'])\n                    if reason_chars>=4096 and not ''.join(output).strip():\n                        reason='reasoning_only_guard'\n                        break\n                if choice.get('finish_reason'):finish=True;reason=choice['finish_reason']\n            if reason=='reasoning_only_guard':break\n        end=clock()\n        if reason=='reasoning_only_guard':finish=True\n        if (first is None and not writing) or not (done or finish):raise ValueError('Incomplete response stream')\n        if writing:\n            text=''.join(output).strip()\n            truncated=len(text)>8000\n            return dict(duration=round(end-start,3),text=text[:8000],reasonChars=reason_chars,truncated=truncated,finish=reason,cap=tokens,generated=positive(usage.get('completion_tokens')) or positive(timing.get('predicted_n')))\n        n=positive(timing.get('predicted_n')) or positive(usage.get('completion_tokens'))\n        speed=positive(timing.get('predicted_per_second'))\n        if not speed and n and n>1 and end-first>0.05:speed=(n-1)/(end-first)\n        return dict(ttft=round(first-start,3),duration=round(end-start,3),tokens=n,decode=round(speed,2) if speed else None,prefill=positive(timing.get('prompt_per_second')),serverRate=bool(positive(timing.get('predicted_per_second'))))\n    finally:c.close()\ndef model_mount():\n    from pathlib import Path\n    for name in Path('/proc').glob('[0-9]*/cmdline'):\n        try:\n            args=name.read_bytes().decode(errors='replace').split('\\0')\n            if os.path.basename(args[0])!='llama-server':continue\n            flag=next((k for k in ('-m','--model') if k in args),None)\n            if not flag:continue\n            item=Path(args[args.index(flag)+1])\n            if not item.is_absolute():continue\n            maps=(name.parent/'maps').read_text(errors='replace')\n            if any(item.name in line and '(deleted)' in line for line in maps.splitlines()):\n                return 'Previous file still mapped. Reload the model.'\n            return subprocess.check_output(['findmnt','-no','SOURCE,TARGET','-T',str(item.resolve(strict=True))],timeout=3,text=True).strip()[:100]+' (configured file)'\n        except (OSError,IndexError,subprocess.SubprocessError):continue\n    return 'Unknown'\n\ndef writing_tasks(port,model):\n    tasks=[\n        ('Invitation','Write a friendly invitation from these notes \u2013 garden party, Saturday at 3, bring a chair.',49152),\n        ('Essay','Write an essay of exactly 500 words in plain English about how a community garden can bring neighbours together. Return only the essay, without a title, headings, introduction to your response or word count.',49152)]\n    for name,prompt,cap in tasks:\n        emit(event='stage',label='Writing test \u00b7 '+name)\n        try:\n            row=request(port,model,0,cap,prompt)\n            emit(event='writing',name=name,prompt=prompt,**row)\n        except Exception as e:\n            emit(event='warning',message=name+' test failed \u00b7 '+str(e)[:120])\n\ndef stress(seconds,tokens,port):\n    emit(event='stage',label='Connecting to llama.cpp')\n    start=clock()\n    errors=[]\n    for p in ([8080,8081] if not port else [port]):\n        try:\n            model=model_at(p)\n            break\n        except Exception as e:errors.append(str(p)+' '+str(e)[:70])\n    else:raise ValueError('Cannot read /v1/models \u00b7 '+' \u00b7 '.join(errors))\n    emit(event='model',port=p,model=model.split('/')[-1][:120],ready=round(clock()-start,3))\n    warm=request(p,model,0,16)\n    first=round(clock()-start-warm['duration']+warm['ttft'],3)\n    emit(event='warm',first=first,warm=warm,mount=model_mount())\n    begin=clock()\n    count=0\n    while clock()-begin<seconds and count<400:\n        count+=1\n        result=request(p,model,count,tokens)\n        emit(event='sample',number=count,seconds=round(clock()-begin,2),result=result)\n    elapsed=round(clock()-begin,2)\n    if len(sys.argv)>5 and sys.argv[5]=='1':writing_tasks(p,model)\n    emit(event='done',elapsed=elapsed,limit=count>=400)\ndef main():\n    seconds,tokens,port,disk=map(int,sys.argv[1:5])\n    if seconds not in (60,180,600) or tokens not in (64,128,256) or port not in (0,8080,8081):raise ValueError('Invalid test settings')\n    signal.alarm(seconds+960+(7200 if sys.argv[5:6]==['1'] else 0))\n    threading.Thread(target=guard,daemon=True).start()\n    initial=gpu()\n    identity=gpu_ids()\n    for row in initial:row.update(identity.get(row['index'],{}))\n    if any(g['temp']>=80 for g in initial):raise ValueError('GPU already at 80 \u00b0C or above')\n    emit(event='gpu',rows=initial)\n    threading.Thread(target=monitor,daemon=True).start()\n    try:\n        devices=json.loads(subprocess.check_output(['lsblk','-Jd','-o','NAME,MODEL,TRAN,ROTA,SERIAL'],text=True,timeout=5))['blockdevices']\n        disks=[dict(device=d['name'],model=d.get('model'),serial=d.get('serial'),bus='NVMe' if d['name'].startswith('nvme') else 'SATA') for d in devices if d['name'].startswith('nvme') or (d.get('tran') in ('sata','ata') and d.get('rota') in (False,0,'0'))]\n        emit(event='disks',rows=disks[:12])\n    except Exception:emit(event='warning',message='Disk identification unavailable')\n    if disk:\n        emit(event='stage',label='Testing SATA / NVMe')\n        try:\n            ns={'__name__':'storage'}\n            exec(DISK_SOURCE,ns)\n            with open('/proc/self/mountinfo') as mounts:emit(event='storage',rows=ns['run'](mounts,True))\n            signal.alarm(seconds+880+(7200 if sys.argv[5:6]==['1'] else 0))\n        except Exception:emit(event='warning',message='Disk test unavailable or timed out')\n    stress(seconds,tokens,port)\nif __name__=='__main__':\n    try:main()\n    except Exception as e:stop(str(e)[:230] or 'Test failed')\n"
 const command="python3 -I -u -c '"+source.replace(/'/g,"'\\''")+"' "+[seconds,tokens,port,+disk,opts.writing===true?1:0].join(' ')
 const proc=launch('/usr/bin/ssh',['-T','-i','/home/hp/.ssh/id_ed25519_memex_model_control','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=8','-o','ServerAliveInterval=10','-o','ServerAliveCountMax=3','hp@'+ip,command],{stdio:['pipe','pipe','pipe']})
 latest.set(ip,j)
 j.proc=proc
 const fail=message=>{if(j.state==='running'){j.state='error';j.stage=String(message).slice(0,320);halt(j)}}
 j.timer=setTimeout(()=>fail('Benchmark timeout'),(seconds+980+(opts.writing===true?7200:0))*1000)
 let pending='',err=''
 proc.stdin.on('error',()=>{})
 proc.stderr.on('data',s=>{err=(err+s).slice(-300)})
 proc.stdout.setEncoding('utf8')
 proc.stdout.on('data',data=>{
  pending+=data
  if(pending.length>131072)return fail('Unexpected output size')
  const lines=pending.split('\n');pending=lines.pop()
  for(const line of lines)try{
   receive(j,JSON.parse(line))
   if(j.state==='complete'){clearTimeout(j.timer);proc.stdin.end()}
  }catch(e){fail(e.message)}
 })
 proc.on('error',e=>fail(e.message))
 proc.on('close',code=>{clearTimeout(j.timer);fail(err||'SSH ended before completion ('+code+')')})
 return snapshot(j)
}
function halt(j){
 clearTimeout(j.timer)
 j.proc.stdin.end()
 const timer=setTimeout(()=>{if(j.proc.exitCode==null)j.proc.kill()},1500)
 timer.unref()
}
const targets=new Map()
async function action(input,load,save){
 if(input.action==='status')return {jobs:[...latest.values()].map(snapshot)}
 if(input.action==='builds'){
  const entries=await load()
  targets.clear()
  for(const row of entries)if(!row.historyOnly)targets.set(row.id,row)
  return {builds:entries.map(({rev,...row})=>row)}
 }
 if(input.action==='start'){
  const build=targets.get(input.buildId)
  if(input.buildId&&(!build||build.ip!==input.ip))throw Error('Refresh and select a matching build')
  return begin({...input,build})
 }
 const j=latest.get(input.ip)
 if(!j||j.id!==input.id)throw Error('Run no longer current')
 if(input.action==='stop'&&j.state==='running'){
  j.state='cancelled';j.stage='Stopped by user';halt(j);return snapshot(j)
 }
 if(input.action==='save'&&j.state==='complete'&&j.build&&!j.saving&&!j.saved){
  j.saving=true
  try{
   await save({id:j.build,rev:j.rev,run:{...snapshot(j),writing:(j.writing||[]).map(({text,...row})=>row)}})
   j.saved=true
   return snapshot(j)
  }finally{j.saving=false}
 }
 throw Error('Invalid action or run state')
}
return {begin,receive,snapshot,action}

})()
module.exports.benchmarkPage=()=>"<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Benchmarks \u00b7 SpecDoc</title>\n<style>\n*{box-sizing:border-box}body{margin:0;color:#142f43;background:#f2f6fa;font:15px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums}nav,main{max-width:1240px;margin:auto;padding:18px 28px}header{background:white;border-bottom:1px solid #d9e3ea}nav,.bar,.controls,footer{display:flex;flex-wrap:wrap;align-items:center;gap:15px}nav strong{margin-right:16px;font-size:18px}a{color:#145d83;text-underline-offset:4px}nav a{text-decoration:none}[aria-current]{color:#106c64;font-weight:700;text-decoration:underline}h1,h2,p{margin:0}h1{font-size:29px;letter-spacing:-.7px}h2{font-size:19px}p,small,.label{color:#52697a}small,.label{font-size:13px}.bar{justify-content:space-between;margin:9px 0 16px}section,article{background:white;border:1px solid #d5e0ea;border-radius:12px;padding:18px;min-width:0}button,select{background:white;color:#15496a;border:1px solid #b7cad7;border-radius:7px;padding:9px 12px;font:inherit;max-width:100%}button{font-weight:600;cursor:pointer}button:disabled{opacity:.45;cursor:default}.primary{background:#105c82;color:white;border-color:#105c82}.stop{color:#a33b26}.controls{align-items:end;gap:16px;margin:12px 0}label{font-size:14px;font-weight:600}label select{display:block;margin-top:5px;font-weight:400}.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin:17px 0}.chip{display:inline-block;background:#edf2f6;padding:4px 10px;font-size:13px;border-radius:20px}.complete,.running{background:#e0f6ed;color:#0d6251}.error,.warn{color:#9e3b1e}.host{display:flex;justify-content:space-between;align-items:center}.metrics{display:grid;grid-template-columns:1fr 1fr;gap:1px;background:#dce6ed;border:1px solid #dce6ed;border-radius:9px;overflow:hidden;margin:14px 0}.metric{background:#f7fbfd;padding:11px 13px}.metric b{display:block;font-size:22px}progress{width:100%;height:9px;accent-color:#118578}article select{width:100%}.result{overflow-wrap:anywhere;min-height:140px}.row{padding:7px 0;border-bottom:1px solid #e6edf2;font-size:14px}.row strong{display:block}footer{margin-top:14px;gap:8px}summary{cursor:pointer}#notice{margin-top:9px}svg{height:45px;width:100%;background:#f4f9fb;border-radius:5px}.space{margin:8px 0}.buttons{display:flex;gap:8px;flex-wrap:wrap}.control{margin-left:auto}input{accent-color:#105c82} @media(max-width:820px){.pair{grid-template-columns:1fr}main,nav{padding:14px}nav{gap:10px}.control{margin:0}article,section{padding:14px}}\n</style>\n<header><nav><strong>SpecDoc</strong><a href=\"/\">Specifications</a><a href=\"/?mode=tasks\">Tasks</a><a href=\"/?mode=inventory\">Inventory</a><a href=\"/?mode=builds\">Builds</a><a href=\"/?mode=benchmarks\" aria-current=\"page\">Benchmarks</a></nav></header>\n<main>\n<div class=\"bar\"><div><h1>Benchmarks</h1><p>Compare sustained llama.cpp inference on two builds.</p></div><a href=\"/?mode=nvme\">SATA / NVMe \u2192 GPU VRAM \u2197</a></div>\n<section><h2>Stress test</h2>\n<div class=\"controls\">\n<label>Duration<select id=\"seconds\"><option value=\"60\">1 minute</option><option value=\"180\">3 minutes</option><option value=\"600\">10 minutes</option></select></label>\n<label>Stress tokens per reply<select id=\"tokens\"><option>64</option><option selected>128</option><option>256</option></select></label>\n<label>Local API port<select id=\"port\"><option value=\"0\">Auto \u00b7 8080 / 8081</option><option>8080</option><option>8081</option></select></label>\n<label style=\"padding-bottom:10px\"><input type=\"checkbox\" id=\"disk\"> Include SATA / NVMe</label>\n<div class=\"buttons control\"><button id=\"both\" class=\"primary\">Run both</button><button id=\"stop\" class=\"stop\" disabled>Stop all</button></div>\n</div>\n<label><input type=\"checkbox\" id=\"writing\" checked> After the stress test, time an invitation and a 500-word essay</label><p>Writing requests thinking off. SpecDoc stops a task after 4,096 reasoning characters without visible text. Writing allows up to 48K (49,152) generated tokens per task, subject to the server context limit. Long replies may add over an hour. Expand each result to review the text. Times include the full response with the model already running. Only timings, prompts, counts and status are saved for these tasks.</p><small>One stream per host, up to 400 requests. Timing starts after warm-up and finishes with the last reply. Tests may wake sleeping models and delay other users. Automatic stop at 80 \u00b0C.</small>\n<p id=\"diskHelp\" hidden>Before inference, write and remove a 256 MiB temporary file on each eligible NVMe and the SATA drive hosting /var/tmp. Requires 2 GiB free per drive. No raw disk writes.</p>\n<p id=\"notice\" role=\"status\"></p>\n</section>\n<div class=\"pair\" id=\"hosts\"></div>\n<section><h2>Compare GPUs</h2>\n<p>Saved runs across current builds, newest first. Compare the same AI model, settings and workload. Each row covers the whole machine. A dual-GPU card can appear as two devices.</p>\n<div style=\"display:flex;gap:14px;flex-wrap:wrap;align-items:end\"><label>AI model<select id=\"compareModel\"></select></label><label>Graphics<select id=\"compareGpu\"></select></label><strong id=\"compareCount\"></strong></div>\n<style>#gpuTable{border-collapse:collapse;width:100%;font-size:14px}#gpuTable td,#gpuTable th{padding:10px;border-bottom:1px solid #dce5e9;text-align:left;white-space:nowrap;vertical-align:top}#gpuTable th{color:#125363;background:#eff7f8}#gpuTable summary{cursor:pointer;color:#126077}#gpuTable tr:hover{background:#f6fafb}</style>\n<div style=\"overflow:auto;max-height:520px;margin-top:14px\"><table id=\"gpuTable\"><thead><tr><th>GPU</th><th>Started UTC</th><th>AI model</th><th>Tokens/s</th><th>First output (s)</th><th>Warm start (s)</th><th>Invitation</th><th>500-word essay</th><th>Peak \u00b0C</th><th>Build and settings</th></tr></thead><tbody id=\"compareBody\"></tbody></table></div>\n<small>Warm start is the median time to the first token. Expand GPU devices for serial numbers and UUIDs when available. Select a matching run in the build\u2019s advert editor.</small></section>\n<section><h2>SATA and NVMe</h2><p>Use the <a href=\"/?mode=nvme\">storage and VRAM benchmark</a> to time a specific weights file, inspect SMART health and save results to an inventory note.</p>\n<details class=\"space\"><summary>How to interpret the results</summary>\n<p>First output includes model lookup and any wake-up. It is a cold start only if the model was unloaded. Subsequent requests measure sustained performance. TTFT is time to the first content or reasoning token. The chart shows decode tokens/s for the last 60 replies.</p>\n<p>Compare like-for-like models, quantisations and settings. Unknown figures are shown as a dash. Thermal peaks are sampled every four seconds. Changes to model paths take effect when llama.cpp reloads the model.</p>\n<p>Save to build adds a run under LLM Benchmarks and keeps earlier results. Other notes and manually entered readings are preserved. Unsaved runs remain in memory until replaced or the service restarts.</p></details></section>\n</main>\n<script>\nconst $=id=>document.getElementById(id),ips=['192.168.1.169','192.168.1.185']\nconst esc=x=>String(x??'\u2014').replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c]))\nconst value=(x,s='')=>x==null?'\u2014':esc(x)+s\nconst states={},cards={}\nlet building=true,refreshing=false\nasync function api(body){\n const response=await fetch('/api/benchmarks',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})\n const data=await response.json()\n if(!response.ok)throw Error(data.error||'Request failed')\n return data\n}\nfunction note(text){$('notice').textContent=text}\nfunction buttons(){\n const busy=ips.some(ip=>states[ip]?.state==='running')\n $('both').disabled=building||busy;$('stop').disabled=!busy\n}\nfunction writingPanel(j){\n if(!j?.writing?.length)return ''\n return '<h3>Everyday writing \u00b7 warmed up</h3>'+j.writing.map(x=>\n '<details class=\"row\" data-task=\"'+esc(x.name)+'\"><summary>'+esc(x.name)+' \u00b7 '+(x.truncated?'preview only':esc(x.words)+' words')+' \u00b7 '+esc(x.duration)+' s \u00b7 '+esc(x.status==='Off target'?'Finished · target 500 words':x.status)+' · finish '+esc(x.finish||'unreported')+'</summary><p>Tokens · '+esc(x.generated??'unknown')+' of '+esc(x.cap)+' · Reported reasoning characters '+esc(x.reasonChars??'unknown')+'</p><p>'+esc(x.prompt)+'</p><div style=\"white-space:pre-wrap;overflow-wrap:anywhere\">'+esc(x.text)+'</div></details>').join('')\n}\nfunction draw(ip,j){\n const card=cards[ip],m=j?.metrics||{},state=j?.state||'idle',running=state==='running'\n const badge=card.querySelector('.chip')\n badge.textContent=state;badge.className='chip '+state\n const select=card.querySelector('select')\n select.disabled=running\n const action=card.querySelector('.run')\n action.disabled=building\n action.textContent=running?'Stop test':'Run test'\n action.className='run '+(running?'stop':'primary')\n const save=card.querySelector('.save')\n save.disabled=state!=='complete'||!j.build||j.saved||card.saving\n save.textContent=j?.saved?'Saved':card.saving?'Saving\u2026':'Save to build'\n const metric=(name,x)=>'<div class=\"metric\"><span class=\"label\">'+name+'</span><b>'+x+'</b></div>'\n const series=j?.history||[],max=Math.max(1,...series.filter(Number.isFinite))\n const chart=series.map((x,i)=>x==null?'':'<rect x=\"'+i*5+'\" y=\"'+(40-39*x/max)+'\" width=\"4\" height=\"'+(39*x/max)+'\" fill=\"#108476\"/>').join('')\n const gpu=(j?.gpus||[]).map(g=>'<div class=\"row\"><strong>GPU '+esc(g.index)+' \u00b7 '+esc(g.name)+'</strong>'+value(g.temp,' \u00b0C')+' \u00b7 peak '+value(g.peaktemp,' \u00b0C')+' \u00b7 '+value(g.util,'% load')+' \u00b7 '+value(g.used,' MiB')+' \u00b7 '+value(g.power,' W')+'</div>').join('')\n const disks=(j?.disks||[]).map(d=>'<div class=\"row\"><strong>'+esc(d.bus)+' \u00b7 '+esc(d.model||d.device)+'</strong>'+esc(d.device)+' \u00b7 '+(d.read?value(d.read,' MB/s read')+' \u00b7 '+value(d.write,' MB/s write')+' \u00b7 '+value(d.iops,' IOPS'):esc(d.error||'No disk measurement'))+'</div>').join('')\n const open=Array.from(card.querySelectorAll('details[open]'),x=>x.dataset.task)\n const elapsed=running&&j.warmAt&&!j.stage.startsWith('Writing test')?Math.max(0,Math.floor((Date.now()-j.warmAt)/1000)):j?.elapsed||0\n const per=j?Math.min(100,100*elapsed/j.seconds):0\n card.querySelector('.result').innerHTML='<p class=\"space '+(state==='error'?'warn':'')+'\">'+esc(j?.stage||'Ready to test')+' \u00b7 '+elapsed+' s</p><progress max=\"100\" value=\"'+per+'\"></progress>'+\n '<div class=\"space\">'+esc(j?.model||'Model detected at start')+(j?.port?' \u00b7 port '+esc(j.port):'')+'</div>'+\n (j?.title?'<small>Run for '+esc(j.title)+'</small>':'')+\n '<div class=\"metrics\">'+metric('First output',value(j?.first,' s'))+metric('Decode \u00b7 tokens/s',value(m.decode))+metric('Median TTFT',value(m.ttft,' s'))+metric('Prefill \u00b7 tokens/s',value(m.prefill))+'</div>'+\n writingPanel(j)+\n (chart?'<svg aria-label=\"Decode tokens per second\" viewBox=\"0 0 300 42\" preserveAspectRatio=\"none\">'+chart+'</svg>':'')+\n '<small>'+value(m.requests??0,' replies')+' \u00b7 P95 TTFT '+value(m.p95,' s')+' \u00b7 '+value(m.tokens,' tokens')+(m.estimated?' \u00b7 estimated decode':'')+'</small>'+gpu+disks+\n (j?.mount?'<div class=\"row\">Model mount \u00b7 '+esc(j.mount)+'</div>':'')+\n (j?.warnings||[]).map(t=>'<p class=\"warn\">'+esc(t)+'</p>').join('')\n for(const item of card.querySelectorAll('details[data-task]'))item.open=open.includes(item.dataset.task)\n}\nasync function run(ip,action){\n const card=cards[ip]\n const button=card.querySelector(action==='save'?'.save':'.run')\n if(action==='save')card.saving=true\n button.disabled=true\n try{\n  const result=await api({action,ip,id:states[ip]?.id,buildId:card.querySelector('select').value,seconds:+$('seconds').value,tokens:+$('tokens').value,port:+$('port').value,disk:$('disk').checked,writing:$('writing').checked})\n  states[ip]=result\n  if(action==='save'){note('Saved '+result.title);await builds()}\n }catch(e){note(ip+' \u00b7 '+e.message)}\n finally{card.saving=false;draw(ip,states[ip]);buttons()}\n}\nfor(const ip of ips){\n const card=document.createElement('article')\n card.innerHTML='<div class=\"host\"><h2>'+ip+'</h2><span class=\"chip\">idle</span></div><label>Build<select><option value=\"\">Run without saving</option></select></label><div class=\"result\"></div><footer><button class=\"run\">Run test</button><button class=\"save\">Save to build</button></footer>'\n $('hosts').append(card);cards[ip]=card\n card.querySelector('.run').onclick=()=>run(ip,states[ip]?.state==='running'?'stop':'start')\n card.querySelector('.save').onclick=()=>run(ip,'save')\n draw(ip)\n}\nlet historyRows=[]\nfunction loadHistory(builds){\n historyRows=builds.flatMap(b=>(b.history||[]).map(x=>({...x,build:b.title,buildId:b.id}))).sort((a,b)=>b.date.localeCompare(a.date))\n for(const [id,key,label] of [['compareModel','model','All AI models'],['compareGpu','gpu','All GPUs']]){\n  const select=$(id),old=select.value\n  select.replaceChildren(new Option(label,''))\n  for(const v of [...new Set(historyRows.map(x=>x[key]).filter(Boolean))].sort())select.add(new Option(v,v))\n  select.value=Array.from(select.options).some(o=>o.value===old)?old:''\n  select.onchange=drawHistory\n }\n drawHistory()\n}\nfunction drawHistory(){\n const rows=historyRows.filter(x=>(!$('compareModel').value||x.model===$('compareModel').value)&&(!$('compareGpu').value||x.gpu===$('compareGpu').value))\n $('compareCount').textContent=rows.length+' saved runs'\n $('compareBody').innerHTML=rows.map(x=>{\n  const device=[...x.serial,...x.uuid].map(esc).join('<br>')||'Identity unavailable'\n  const td=v=>'<td>'+esc(v??'\u2014')+'</td>'\n  return '<tr><td><strong>'+esc(x.gpu||'Unknown')+'</strong><details><summary>'+esc(x.devices)+' GPU devices</summary>'+device+'</details></td>'+\n   td(x.date.replace('T',' ').replace('Z',''))+td(x.model)+td(x.decode||'\u2014')+td(x.first)+td(x.ttft)+td(x.tasks.Invitation)+td(x.tasks.Essay)+td(x.peak)+\n   '<td>'+esc(x.build)+'<br><small>'+esc(x.work)+' \u00b7 '+value(x.elapsed,' s')+' \u00b7 Essay limit '+esc(x.limit||'unknown')+'</small></td></tr>'\n }).join('')||'<tr><td colspan=\"10\">No matching results. Save a completed test to a build.</td></tr>'\n}\nasync function builds(){\n try{\n  const data=await api({action:'builds'})\n  loadHistory(data.builds)\n  for(const ip of ips){\n   const s=cards[ip].querySelector('select'),old=s.value\n   const matches=data.builds.filter(b=>b.ip===ip&&!b.historyOnly)\n   s.replaceChildren(new Option('Run without saving',''))\n   for(const b of matches)s.add(new Option(b.title,b.id))\n   s.value=matches.find(b=>b.id===old)?.id||(matches.length===1?matches[0].id:'')\n   if(!matches.length)note('Save a discovery scan with the current IP to link '+ip+' to a build.')\n  }\n }catch(e){note('Build list unavailable \u00b7 '+e.message)}\n finally{building=false;for(const ip of ips)draw(ip,states[ip]);buttons()}\n}\nasync function refresh(){\n if(refreshing)return\n refreshing=true\n try{for(const j of (await api({action:'status'})).jobs){states[j.ip]=j;draw(j.ip,j)}buttons()}\n catch(e){note(e.message)}\n finally{refreshing=false}\n}\n$('disk').onchange=()=>{$('diskHelp').hidden=!$('disk').checked}\n$('both').onclick=()=>{$('both').disabled=true;ips.forEach(ip=>run(ip,'start'))}\n$('stop').onclick=()=>ips.filter(ip=>states[ip]?.state==='running').forEach(ip=>run(ip,'stop'))\n$('both').disabled=true\nrefresh();builds();setInterval(refresh,2500)\n</script></html>\n"

function assemblyRank(x){const s=String(x.category||'')+' '+String(x.product||'');if(/shroud|fan|cooler|heatsink|heat sink/i.test(s))return 6;if(/chassis|case|enclosure/i.test(s))return 0;if(/power supply|\bpsu\b/i.test(s))return 1;if(/motherboard|mainboard|system board/i.test(s))return 2;if(/\bcpu\b|processor|xeon|core i[3579]/i.test(s))return 3;if(/memory|\bram\b|dimm/i.test(s))return 4;if(/storage|ssd|nvme|hard drive|\bhdd\b/i.test(s))return 5;if(/gpu|graphics|tesla|geforce|radeon/i.test(s))return 7;return 8}
function assemblyOrder(items){return [...items].sort((a,b)=>assemblyRank(a)-assemblyRank(b)||String(a.product).localeCompare(String(b.product))||String(a.inventoryId).localeCompare(String(b.inventoryId)))}
function allocatedCategory(x){const labels=['Chassis','Power supply','Motherboard','CPU','Memory','Storage','Cooling','GPU','Other'];return labels[assemblyRank(x)]||'Other'}
function legacyPage(d){
 const statuses=['planning','assembly','deployment','benchmarking','ready']
 return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>Edit Build</title><style>body{font:16px/1.5 system-ui;background:#f3f6fa;color:#172538;max-width:44rem;margin:auto;padding:24px}
 form{display:grid;gap:18px;padding:22px;background:white;border:1px solid #dce3eb;border-radius:12px}
 a{color:#245e9e}button,select{font:inherit;padding:8px;border-radius:6px}button{background:#245e9e;color:white;border:0;justify-self:start;padding:10px 18px}h1{overflow-wrap:anywhere;font-size:1.5rem}</style></head>
 <body><a href="/?mode=builds">← Builds</a><h1>${esc(d.title)}</h1>
 <p>This build uses the older format. <a href="${esc(d.url)}">Open in HedgeDoc</a> to edit parts, labour or fixed profit.</p>
 <form id="legacy"><label>Build status <select name="status" required>
 ${statuses.includes(d.status)?'':'<option value="">Choose status</option>'}
 ${statuses.map(v=>`<option${v===d.status?' selected':''}>${v}</option>`).join('')}</select></label>
 <label><input type="checkbox" name="current" ${d.current?'checked':''}> Show in current builds</label>
 <button>Save changes</button><output role="status"></output></form>
 <script>
 const form=document.querySelector('#legacy')
 form.onsubmit=async event=>{
   event.preventDefault()
   const button=form.querySelector('button'),result=form.querySelector('output')
   button.disabled=true
   try{
     const data={id:${JSON.stringify(d.id)},revision:${JSON.stringify(d.revision)},legacy:true,
       status:form.elements.status.value,current:form.elements.current.checked}
     const r=await fetch('/api/builds/edit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)})
     if(!r.ok)throw Error((await r.json()).error||'Save failed')
     location.assign('/?mode=builds')
   }catch(e){result.textContent=e.message;button.disabled=false}
 }
 </script></body></html>`
}
function editPage(d){if(d.legacy)return legacyPage(d);return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Edit Build</title><style>*{box-sizing:border-box}body{font:14px/1.5 system-ui,sans-serif;background:#f3f6fa;color:#172538;margin:0 auto;padding:clamp(14px,3vw,32px);max-width:1250px}a{color:#245e9e;text-underline-offset:3px}h1{font-size:clamp(21px,3vw,30px);line-height:1.25;margin:18px 0 22px;overflow-wrap:anywhere}h2{font-size:19px;margin:20px 0 8px}nav{display:flex;flex-wrap:wrap;gap:16px;padding:12px 0;border-bottom:1px solid #dce3eb}form{display:grid;gap:12px;background:white;border:1px solid #dce3eb;border-radius:16px;padding:clamp(12px,2vw,24px);box-shadow:0 4px 18px #1725380a;min-width:0}label{display:flex;align-items:center;flex-wrap:wrap;gap:8px 16px;margin:0;font-weight:550}label>input:not([type=checkbox]),label>select{flex:1 1 220px;min-width:0;max-width:100%}input,select,button{font:inherit;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;background:white;color:inherit}input[type=checkbox]{accent-color:#245e9e;width:18px;height:18px;flex:none}input:focus,select:focus,button:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}button{background:#245e9e;color:white;border:0;font-weight:650;cursor:pointer;justify-self:start;padding:11px 20px}button:disabled{opacity:.55;cursor:wait}fieldset{min-width:0;border:1px solid #dce3eb;border-radius:12px;padding:12px}legend{font-weight:700;padding:0 8px}table{width:100%;border-collapse:collapse;font-size:13px}td,th{padding:10px 8px;text-align:left;border-bottom:1px solid #e5eaf0}th{background:#edf2f7;font-weight:650}tr:nth-child(even){background:#f8fafc}td input[type=number]{width:76px}.scroll{overflow:auto;max-width:100%}form>p{margin:0;color:#526276}#result:not(:empty){padding:10px 14px;background:#fff4e5;color:#854d0e;border-radius:8px}#result:empty{display:none}form>section{border:1px solid #dce7f4!important;border-radius:12px!important;max-width:none!important}#sale{font-size:clamp(20px,3vw,30px)!important}#edit>h2{border-top:1px solid #e5eaf0;padding-top:16px}@media(max-width:520px){label>input:not([type=checkbox]),label>select{flex-basis:100%}td,th{padding:7px 5px}button{width:100%}}</style><a href="/?mode=builds">Back to Builds</a><h1>${(()=>{const b=(d.builds||[]).find(x=>x.id===d.id);return b&&(String(b.url).startsWith('http://')||String(b.url).startsWith('https://'))?`<a href="${esc(b.url)}">${esc(b.title||d.id)}</a>`:esc(b?.title||d.id)})()}</h1><form id="edit"><section style="background:#eef4fa;padding:16px;border-radius:8px;max-width:850px" aria-live="polite"><h2 style="margin-top:0">Estimated sale price</h2><strong id="sale" style="font-size:30px">Calculating…</strong><p id="breakdown"></p><p id="missing"></p><small>Live estimate using current inventory unit prices. Save to update the build note.</small></section>${require('./build-pricing-ui').panel()}<p id="result" role="status" aria-live="polite"></p><section id="allocated-summary" style="padding:12px;background:#fff"><h2 style="margin:0 0 8px">Allocated parts overview</h2><p id="allocation-count" role="status"></p><div class="scroll" style="overflow:auto"><table><thead><tr><th>Category</th><th>Part</th><th>Qty</th><th>Unit price</th></tr></thead><tbody id="allocated-rows"></tbody></table></div><p id="allocation-gaps"></p><small>Category coverage only; does not confirm compatibility or assembly completion. Integrated components may not require separate allocations.</small><p><a href="#allocation-editor">Change allocated parts</a></p></section><label>Status <select name="status">${['planning','assembly','deployment','benchmarking','ready'].map(s=>`<option ${s===d.status?'selected':''}>${s}</option>`).join('')}</select></label><label>Labour rate £ <input name="rate" type="number" min="0" step="0.01" value="${esc(d.rate)}" required></label><label>Overhead % (parts + labour) <input name="profit" type="number" min="0" max="1000" step="0.01" value="${esc(d.profit)}" required>${d.profit===''?'<small>Enter overhead percentage; legacy fixed overhead is not converted automatically.</small>':''}</label><h2>Record labour</h2><label>Activity <input name="activity"></label><label>Hours <input name="hours" type="number" min="0" step="0.01"></label><h2>Build issue tasks</h2><p>Private build task list. Tick resolved issues and save.</p>${(d.issues||[]).map((x,i)=>`<label><input type="checkbox" name="issueDone" value="${i}" ${x.done?'checked':''}> ${esc(x.text)}</label>`).join('')}<label>New issue (creates a task) <input name="issue" maxlength="500"></label><label>Benchmark result (model, context, tokens/s etc.) <input name="benchmark"></label><h2 id="allocation-editor">Edit allocated parts</h2><p>Saving refreshes unit costs from inventory. Uncheck to release.</p><div class="scroll"><table><thead><tr><th>Select</th><th>Part</th><th>Stock</th><th>Qty</th><th>Unit price</th></tr></thead>${assemblyOrder(d.items).map(x=>{const p=d.parts.find(p=>p.id===x.inventoryId);return `<tr data-category="${esc(allocatedCategory(x))}" data-cents="${x.unitCost!=null&&x.currency==='GBP'&&Number.isFinite(Number(x.unitCost))?Math.round(Number(x.unitCost)*100):''}"><td><input name="part" type="checkbox" value="${esc(x.inventoryId)}" ${p?'checked':''}></td><td>${esc(x.inventoryId)} ${esc(x.product)}</td><td>${esc(x.available??'Unknown')} available</td><td><input type="number" min="1" value="${esc(p?.qty||1)}"></td><td>${x.unitCost!=null&&x.currency==='GBP'?esc(Number(x.unitCost).toFixed(2)):'Unknown'}</td></tr>`}).join('')}</table></div></form><script>const f=document.querySelector('form');const recorded=${JSON.stringify(d.labourCents)};const gbp=n=>'£'+(n/100).toFixed(2);function estimate(){let parts=0,missing=0,invalid=false;for(const x of f.querySelectorAll('[name=part]:checked')){const row=x.closest('tr'),qty=Number(row.querySelector('[type=number]').value);if(!Number.isSafeInteger(qty)||qty<1){invalid=true;continue}if(row.dataset.cents===''){missing++;continue}parts+=Number(row.dataset.cents)*qty}const rate=Math.round(Number(f.elements.rate.value)*100),hours=Number(f.elements.hours.value),percent=Number(f.elements.profit.value);const labour=recorded+Math.round(rate*hours);const overhead=Math.round((parts+labour)*Math.round(percent*100)/10000);const total=parts+labour+overhead;invalid=invalid||!Number.isFinite(total)||rate<0||hours<0||percent<0||percent>1000||!f.elements.rate.value||!f.elements.profit.value;document.querySelector('#sale').textContent=invalid?'Invalid inputs':missing?'Incomplete — '+gbp(total)+' known subtotal':gbp(total);document.querySelector('#breakdown').textContent='Parts '+gbp(parts)+' · Labour '+gbp(labour)+' · Overhead ('+percent+'%) '+gbp(overhead);document.querySelector('#missing').textContent=missing?missing+' selected part(s) missing GBP unit prices. Final sale price unknown.':''}f.addEventListener('input',estimate);f.addEventListener('change',estimate);estimate();function allocationOverview(){const body=document.querySelector('#allocated-rows');body.replaceChildren();const covered=new Set();let count=0;for(const box of f.querySelectorAll('[name=part]:checked')){const row=box.closest('tr'),category=row.dataset.category,qty=row.querySelector('[type=number]').value;covered.add(category);count++;const tr=document.createElement('tr');for(const value of [category,row.cells[1].textContent,qty,row.dataset.cents===''?'Unknown':gbp(Number(row.dataset.cents))]){const td=document.createElement('td');td.textContent=value;tr.append(td)}body.append(tr)}document.querySelector('#allocation-count').textContent=count+' selected component line(s)';const gaps=['Chassis','Power supply','Motherboard','CPU','Memory','Storage','Cooling'].filter(c=>!covered.has(c));document.querySelector('#allocation-gaps').textContent=gaps.length?'No separate allocation: '+gaps.join(', '):'All core component categories represented.'}f.addEventListener('input',allocationOverview);f.addEventListener('change',allocationOverview);allocationOverview();f.onsubmit=async e=>{e.preventDefault();const b=f.querySelector('button[type=submit]');if(b.disabled)return;b.disabled=true;try{const data=Object.fromEntries(new FormData(f));data.id=${JSON.stringify(d.id)};data.revision=${JSON.stringify(d.revision)};data.issueDone=[...f.querySelectorAll('[name=issueDone]:checked')].map(x=>Number(x.value));data.parts=[...f.querySelectorAll('[name=part]:checked')].map(x=>({id:x.value,qty:Number(x.closest('tr').querySelector('[type=number]').value)}));const r=await fetch('/api/builds/edit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});const j=await r.json();if(!r.ok)throw Error(j.error);location.reload()}catch(e){document.querySelector('#result').textContent=e.message;b.disabled=false}};</script>${require('./build-pricing-ui').script(d)}`}
module.exports.editPage=editPage
