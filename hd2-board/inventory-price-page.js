'use strict'
function page(){return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Check Price</title><style>body{font:16px system-ui;background:#f5f7fa;color:#182333;margin:0}main{max-width:1050px;margin:auto;padding:24px}a{color:#245b99}button{font:inherit;padding:10px}table{border-collapse:collapse;width:100%;background:white}td,th{padding:12px;text-align:left;border-bottom:1px solid #ddd}section{overflow:auto}small{color:#526174}</style></head><body><main><a href="/?mode=inventory">← Inventory</a><h1 id="title">Check Price</h1><button id="run">Search again</button><div><button type="button" data-hermes-control="stop">Stop Hermes</button> <button type="button" data-hermes-control="restart">Restart Hermes</button> <span id="hermes-control-status" role="status"></span></div><p id="identity"></p><p id="marketplace-links" hidden></p><p hidden><a id="facebook-query" target="_blank" rel="noopener noreferrer" hidden></a></p><p hidden><a id="vinted-query" target="_blank" rel="noopener noreferrer" hidden></a></p><p id="status" role="status"></p><p id="skills"></p><details id="price-audit" hidden style="margin:12px 0"><summary style="cursor:pointer;color:#245b99"></summary><div style="max-height:310px;overflow:auto"></div></details><section><table><thead><tr><th>Listing</th><th>Type</th><th>GBP</th><th>Date</th></tr></thead><tbody id="rows"></tbody></table></section><h2 id="median"></h2><select id="variant-choice" hidden aria-label="V100 variant" style="font:inherit;padding:8px"></select><p id="notes"></p><p><label>Unit cost (GBP) <input id="amount" type="number" min="0" max="9999999.99" step="0.01" disabled></label> <button id="apply" disabled>Apply price</button></p><p id="save-status" role="status"></p><small id="save-hint">Review listing evidence before applying. Updates the original inventory note.</small></main><script>document.querySelectorAll('[data-hermes-control]').forEach(b=>b.onclick=async()=>{const action=b.dataset.hermesControl;if(!confirm((action==='restart'?'Restart':'Stop')+' Hermes? This will interrupt ALL active Hermes sessions, including Web UI, Conduit and inventory searches. Unsaved responses may be lost. llama.cpp will not be restarted.'))return;const buttons=document.querySelectorAll('[data-hermes-control]'),status=document.getElementById('hermes-control-status');buttons.forEach(x=>x.disabled=true);status.textContent='Working…';try{const r=await fetch('/api/inventory/hermes-control',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action})});const d=await r.json();if(!r.ok||!d.ok)throw Error(d.error||'Control failed');status.textContent=d.message}catch(e){status.textContent=e.message+' — check Hermes status before retrying'}finally{buttons.forEach(x=>x.disabled=false)}});
const vintedQuery=${require('./pricing-sources').vintedQuery.toString()};
const listingKey=${require('./pricing-sources').listingKey.toString()};
const p=new URLSearchParams(location.search),product=p.get('product')||'',partNumber=p.get('part')||'',el=id=>document.getElementById(id);el('title').textContent=product+' — Check Price';
const facebookQuery=${require('./pricing-sources').facebookQuery.toString()};
const ukQuick=['L76557-001','L05757-800','L04618-800','L69242-800'].find(x=>(partNumber+' '+product).toUpperCase().includes(x))
const ukTerms=ukQuick?[ukQuick]:/\\bV100\\b/i.test(product)?['PCIe 16GB','PCIe 32GB','SXM2 16GB','SXM2 32GB'].map(x=>'Tesla V100 '+x):[]
if(ukTerms.length && el('identity').after){
  const box=document.createElement('p')
  box.append('Manual eBay UK searches')
  for(const term of ukTerms){
    const a=document.createElement('a')
    a.href='https://www.ebay.co.uk/sch/i.html?LH_PrefLoc=1&LH_BIN=1&_nkw='+encodeURIComponent(term)
    a.target='_blank'
    a.rel='noopener noreferrer'
    a.textContent=term
    box.append(' · ',a)
  }
  el('identity').after(box)
}
const marketplace=el('marketplace-links')
if(product.trim()){
  const terms=/\\bV100\\b/i.test(product)?['Tesla V100','v100-ai']:[product.trim()]
  marketplace.hidden=false
  marketplace.append('Search Facebook Marketplace · ')
  terms.forEach((term,i)=>{
    const a=document.createElement('a')
    a.href='https://www.facebook.com/marketplace/category/search/?query='+encodeURIComponent(term)
    a.target='_blank'
    a.rel='noopener noreferrer'
    a.textContent=term
    if(i)marketplace.append(' · ')
    marketplace.append(a)
  })
}
const fbTerm=facebookQuery(product)
if(fbTerm){const link=el('facebook-query');link.href='https://www.google.co.uk/search?q='+encodeURIComponent(fbTerm);link.textContent='Check on Google · '+fbTerm;link.hidden=false}
const term=vintedQuery(product)
if(term){const link=el('vinted-query');link.href='https://www.google.co.uk/search?q='+encodeURIComponent(term);link.textContent='Check on Google · '+term;link.hidden=false}
const purchase=p.get('kind')==='required'
if(purchase){
  el('amount').parentElement.firstChild.textContent='Estimated unit cost (GBP) '
  el('apply').textContent='Apply estimate'
  el('save-hint').textContent='Updates the purchase estimate only. Stock and actual unit cost stay unchanged.'
}
const alias=p.get('alias')||'',revision=p.get('revision')||'',eligible=!!alias&&/^[a-f0-9]{64}$/.test(revision)&&p.get('currency')==='GBP';let saved=false;
el('apply').onclick=async()=>{const cost=el('amount').value;if(!eligible||saved||!/^\\d{1,7}(?:\\.\\d{1,2})?$/.test(cost)){el('save-status').textContent='Enter a valid GBP price.';return}if(!confirm('Update '+product+' ('+alias+') '+(purchase?'estimated unit cost':'unit cost')+' from '+(p.get('cost')||'unknown')+' to £'+Number(cost).toFixed(2)+'?'))return;el('apply').disabled=true;el('run').disabled=true;el('amount').disabled=true;try{const r=await fetch('/api/inventory/cost',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({alias,revision,cost,kind:purchase?'required':undefined})});const d=await r.json();if(!r.ok||!d.ok)throw Error(d.error||'Save failed');saved=true;el('save-status').textContent=purchase?'Estimate saved. Refresh Inventory to see it.':'Price saved to HedgeDoc. Return to Inventory to refresh.'}catch(e){el('save-status').textContent=e.message;el('apply').disabled=false;el('amount').disabled=false}finally{el('run').disabled=false}};
const component=Object.fromEntries(Object.entries({...{product,partNumber,brand:p.get('brand')||'',manufacturer:p.get('manufacturer')||'',description:p.get('description')||'',category:p.get('category')||'',spareNumber:p.get('spareNumber')||'',assemblyNumber:p.get('assemblyNumber')||'',formFactor:p.get('formFactor')||'',interface:p.get('interface')||''},manufacturerModel:p.get('manufacturerModel')||''}).filter(([k,v])=>typeof v==='string'&&v.trim()&&!['—','-','unknown','n/a'].includes(v.trim().toLowerCase())).map(([k,v])=>[k,v.trim().slice(0,500)]));el('identity').textContent='Search details: '+Object.entries(component).map(([k,v])=>k+': '+v).join(' · ');
async function run(){el('apply').disabled=true;el('amount').disabled=true;el('amount').value='';el('save-status').textContent=eligible?'':'Open Check Price from Inventory to enable saving.';el('run').disabled=true;el('rows').replaceChildren();el('median').textContent='';el('notes').textContent='';el('skills').textContent='';el('price-audit').hidden=true;el('variant-choice').hidden=true;el('variant-choice').onchange=null;el('status').textContent='Searching for up to 100 results…';try{const result=await (${require('./price-jobs').waitForPrice.toString()})(component);const marker='PRICE_RESULT:';const i=String(result).lastIndexOf(marker);if(i<0)throw Error('No structured listing report returned; retry search.');const tail=result.slice(i+marker.length).trim();const start=tail.indexOf('{'),end=tail.lastIndexOf('}');const data=JSON.parse(tail.slice(start,end+1));const validated=[];const groups={sold:[],asking:[]},seen=new Set();for(const x of (Array.isArray(data.listings)?data.listings:[])){let url;try{url=new URL(x.url)}catch{continue}if(!['https:','http:'].includes(url.protocol)||url.username||url.password||!listingKey(url)||seen.has(listingKey(url))||!Object.hasOwn(groups,x.type)||typeof x.price!=='number'||!Number.isFinite(x.price)||x.price<=0)continue;seen.add(listingKey(url));validated.push(x);groups[x.type].push(x.price);const tr=document.createElement('tr'),td=document.createElement('td'),a=document.createElement('a');a.href=url.href;a.target='_blank';a.rel='noopener noreferrer';a.textContent=(listingKey(url).startsWith('vinted-uk:')?'Vinted UK':listingKey(url).startsWith('facebook:')?'Facebook Marketplace':listingKey(url).startsWith('aliexpress:')?'AliExpress':url.hostname)+' · '+String(x.title||'Listing');if(x.variant)a.textContent=x.variant+" · "+a.textContent;td.append(a);if(x.evidence){const proof=document.createElement('small');proof.style.display='block';proof.textContent=x.evidence;td.append(proof)}tr.append(td);for(const v of [x.type==='sold'?'Sold (snippet)':'Asking','£'+x.price.toFixed(2),x.date==='unknown'?'—':x.date||'—']){const cell=document.createElement('td');cell.textContent=v;tr.append(cell)}el('rows').append(tr)}const medianOf=prices=>{
  if(!prices.length)return null
  const cents=prices.map(v=>Math.round(v*100)).sort((a,b)=>a-b)
  const n=cents.length
  return Math.round((cents[Math.floor((n-1)/2)]+cents[Math.floor(n/2)])/2)/100
}
const sold=medianOf(groups.sold),asking=medianOf(groups.asking)
const variants=new Map()
for(const r of validated){
  if(!r.variant)continue
  if(!variants.has(r.variant))variants.set(r.variant,{sold:[],asking:[]})
  variants.get(r.variant)[r.type].push(r.price)
}
let median=null
const summaries=[]
const chooser=el('variant-choice')
chooser.replaceChildren()
chooser.onchange=null
chooser.hidden=variants.size<2
function choose(prices){
  median=prices?medianOf(prices.sold)??medianOf(prices.asking):null
  const enabled=median!==null&&eligible&&!saved
  el('amount').value=enabled?median.toFixed(2):''
  el('amount').disabled=!enabled
  el('apply').disabled=!enabled
}
if(variants.size){
  chooser.append(new Option('Choose a V100 variant',''))
  for(const [label,prices] of variants){
    chooser.append(new Option(label,label))
    for(const type of ['sold','asking']){
      const amount=medianOf(prices[type])
      if(amount!==null)summaries.push(label+' · Median '+type+' £'+amount.toFixed(2)+' ('+prices[type].length+')')
    }
  }
  chooser.onchange=()=>choose(variants.get(chooser.value))
  choose(variants.size===1?variants.values().next().value:null)
  el('median').style.whiteSpace='pre-line'
  el('median').textContent=summaries.join('\\n')
}else{
  choose(groups)
  el('median').textContent=[
    sold===null?'':('Median sold £'+sold.toFixed(2)+' ('+groups.sold.length+')'),
    asking===null?'':('Median asking £'+asking.toFixed(2)+' ('+groups.asking.length+')')
  ].filter(Boolean).join(' · ')||'No usable listing evidence'
}
const stats=data.audit,failed=/failed|cannot locate/i.test(data.notes||'')
el('status').textContent=failed?'Price research failed':'Research complete'
el('notes').textContent=[String(data.notes||''),failed?'':(sold===null?'No explicit sold price found.':'Sold prices come from search snippets.'),median!==null?'Verify the listing and variant before applying.':''].filter(Boolean).join(' ')
if(stats){
  const hidden=stats.returned-stats.candidates,review=stats.candidates-stats.selected
  el('skills').textContent=stats.returned+' returned · '+hidden+' filtered · '+stats.candidates+' candidates · '+review+' excluded in review · '+stats.selected+' selected'
  if(stats.sources){
    el('skills').textContent+=' · Returned / reviewed / selected — '+Object.entries(stats.sources).map(([name,v])=>name+' '+v.join('/')).join(' · ')
    if(stats.errors?.length&&stats.errors.length<4)el('status').textContent='Partial results'
  }
  const box=el('price-audit'),body=box.querySelector('div')
  box.hidden=false
  box.querySelector('summary').textContent='Review filters and results ('+stats.returned+')'
  body.replaceChildren()
  const line=(tag,value)=>{const node=document.createElement(tag);node.textContent=value;body.append(node)}
  line('p',Object.entries(stats.reasons).sort((a,b)=>b[1]-a[1]).map(([k,v])=>k+' ('+v+')').join(' · ')||'No pre-filter exclusions')
  for(const r of stats.rows){
    const para=document.createElement('p')
    para.textContent='#'+r.rank+' · '+(r.source||'')+' · '+(r.variant?r.variant+' · ':'')+r.reason+' — '+(r.title||'Untitled')
    if(r.url){
      try{
        const addr=new URL(r.url)
        if(['https:','http:'].includes(addr.protocol)&&!addr.username&&!addr.password){
          const link=document.createElement('a')
          link.href=addr.href
          link.target='_blank'
          link.rel='noopener noreferrer'
          link.textContent=Number.isFinite(r.price)?' £'+r.price.toFixed(2)+' · View listing':' · Check listing manually'
          para.append(link)
        }
      }catch{}
    }
    body.append(para)
  }
}
}catch(e){el('status').textContent=e.message}finally{el('run').disabled=false}}el('run').onclick=run;if(product)run();else el('status').textContent='Select a component from Inventory.';
</script></body></html>`}module.exports={page}
