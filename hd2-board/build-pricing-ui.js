'use strict'
function panel(){
  return `<style>
.bp-bar{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.bp-bar label{gap:6px;font-size:13px}
#price-all{background:#09695f}#bp{padding:14px;min-width:0}#bp h2{margin:0 auto 0 0}
#bp p{margin:7px 0}#bp small,#bp details{color:#475969}
#bp-list>div{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px;padding:12px 0;border-top:1px solid #e1e8ef;overflow-wrap:anywhere}
#bp-list small,#bp-list a{display:block}#bp summary{cursor:pointer;color:#245e9e}
#bp-list label{display:flex;gap:4px;flex-wrap:nowrap}#bp-list input[type=text]{width:90px;flex:none;padding:7px}
#bp-list input:invalid{border-color:#b45309}#bp .secondary{background:white;border:1px solid #aac0d2;color:#245e9e;padding:7px 12px}
#bp-actions[hidden]{display:none}#bp-status{color:#155e57;font-weight:600}
@media(max-width:525px){#bp-list>div{grid-template-columns:1fr}#bp .secondary{width:auto}}
</style><div class="bp-bar"><button type="submit">Save build</button>
<button type="button" id="price-all">Price all parts</button>
<label><input type="checkbox" id="bp-refresh">Recheck saved prices</label></div>
<section id="bp" hidden><div class="bp-bar"><h2>Unit prices · GBP</h2><button class="secondary" id="bp-stop" type="button">Stop queue</button></div>
<p id="bp-status" role="status"></p><small id="bp-info"></small><div id="bp-list"></div>
<div id="bp-actions" class="bp-bar" hidden><button type="button" class="secondary" id="bp-select">Select missing prices</button>
<button type="button" id="bp-apply">Apply selected prices</button></div><p role="status" id="bp-msg"></p></section>`
}

function mount(buildId,revision){
  const el=id=>document.getElementById(id)
  const form=el('edit'),save=form.querySelector('button[type=submit]'),start=el('price-all')
  const refresh=el('bp-refresh'),stop=el('bp-stop'),status=el('bp-status'),info=el('bp-info')
  const list=el('bp-list'),actions=el('bp-actions'),apply=el('bp-apply'),select=el('bp-select'),msg=el('bp-msg')
  const path='/api/builds/pricing'
  const node=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n}
  const money=n=>n===null?'Unknown':'£'+(n/100).toFixed(2)
  const boxes=()=>new Map([...form.querySelectorAll('[name=part]:checked')].map(x=>[x.value,x.closest('tr')]))
  const parts=()=>Array.from(boxes(),([id,tr])=>({id,qty:Number(tr.querySelector('[type=number]').value)}))
  const key='specdoc.price.'+buildId+'.'+revision
  let job,entries=[],writing=false,selection
  function remember(value){try{if(value)sessionStorage.setItem(key,JSON.stringify(value));else sessionStorage.removeItem(key)}catch{}}
  function sync(row,price){
    const tr=boxes().get(row.id)
    if(!tr)return
    tr.dataset.cents=price===null?'':String(price)
    tr.cells[4].textContent=price===null?'Unknown':(price/100).toFixed(2)
  }
  async function post(url,data){
    const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)})
    const result=await r.json()
    if(!r.ok)throw Error(result.error||'HTTP '+r.status)
    return result
  }
  function count(){
    const n=entries.filter(x=>x.box.checked&&!x.box.disabled).length
    apply.disabled=writing||!n
    apply.textContent='Apply selected prices ('+n+')'
    select.disabled=writing||!entries.some(x=>x.bulk&&!x.box.disabled)
  }
  function draw(j){
    status.textContent=j.stage
    info.textContent=j.rows.length?j.inventoryCount+' inventory records · '+j.rows.length+' selected lines · '+j.rows.filter(r=>r.price!==null).length+' already priced'+(j.searches!=null?' · '+j.searches+' distinct searches':''):''
    const done=j.state==='done'
    list.replaceChildren()
    entries=[]
    for(const r of j.rows){
      const line=node('div'),description=node('div')
      description.append(node('strong',r.id+' · '+r.product+(r.qty>1?' × '+r.qty:'')))
      const detail=node('small','Current '+money(r.price)+' · '+r.message+(r.shared>1?' · Shared search for '+r.shared+' lines':''))
      description.append(detail)
      if(r.listings?.length){
        const d=node('details')
        d.append(node('summary','View '+r.listings.length+' listings'))
        for(const x of r.listings){
          const a=node('a',money(x.amount)+' · '+x.type+' · '+new URL(x.url).hostname+' · '+x.title)
          a.href=x.url;a.target='_blank';a.rel='noopener noreferrer'
          d.append(a)
        }
        if(r.notes)d.append(node('small',r.notes))
        description.append(d)
      }
      line.append(description)
      if(done && r.writable && r.status!=='saved' && boxes().has(r.id)){
        const label=node('label'),box=node('input'),amount=node('input')
        box.type='checkbox';box.setAttribute('aria-label','Apply '+r.id)
        amount.type='text';amount.inputMode='decimal';amount.placeholder='Unit price'
        amount.setAttribute('aria-label',r.id+' GBP per unit')
        amount.value=r.suggested===null?'':(r.suggested/100).toFixed(2)
        amount.onkeydown=e=>{if(e.key==='Enter')e.preventDefault()}
        box.onchange=count
        amount.oninput=()=>{box.checked=!!amount.value;count()}
        label.append(box,' £ ',amount)
        line.append(label)
        entries.push({r,box,amount,detail,bulk:r.price===null&&r.suggested>0})
      }else line.append(node('strong',money(r.suggested??r.price)))
      list.append(line)
      if(done)sync(r,r.price)
    }
    actions.hidden=!entries.length
    if(done){
      estimate();allocationOverview();count()
      msg.textContent=entries.length?'Review the links and tick prices to save in HedgeDoc. Select missing prices skips saved and £0 entries.':'No pending prices to apply.'
    }
  }
  function busy(flag){
    start.disabled=refresh.disabled=flag
    stop.hidden=!flag
    stop.disabled=false
  }
  async function poll(){
    let errors=0,last=''
    for(;;){
      let j
      try{j=await post(path,{action:'status',jobId:job});errors=0}
      catch(e){if(++errors>=3)throw e;status.textContent='Reconnecting…'}
      if(j){
        const next=JSON.stringify(j)
        if(next!==last)draw(j)
        last=next
        if(j.state!=='running'){remember(null);return}
      }
      await new Promise(r=>setTimeout(r,1600))
    }
  }
  async function run(resume){
    if(save.disabled||writing)return
    el('bp').hidden=false
    busy(true);stop.disabled=true
    actions.hidden=true;entries=[];list.replaceChildren();msg.textContent=info.textContent=''
    status.textContent='Reading HedgeDoc inventory…'
    try{
      selection=resume?.selection||parts()
      job=resume?.job||(await post(path,{action:'start',buildId,revision,parts:selection,refresh:refresh.checked})).jobId
      remember({job,selection});stop.disabled=false
      await poll()
    }catch(e){status.textContent=e.message;remember(null)}
    finally{busy(false)}
  }
  start.onclick=()=>run()
  stop.onclick=async()=>{
    stop.disabled=true
    try{await post(path,{action:'cancel',jobId:job})}catch(e){msg.textContent=e.message;stop.disabled=false}
  }
  select.onclick=()=>{
    const eligible=entries.filter(x=>x.bulk&&!x.box.disabled&&Number(x.amount.value)>0)
    const check=eligible.some(x=>!x.box.checked)
    for(const x of eligible)x.box.checked=check
    count()
  }
  const unchanged=()=>JSON.stringify(selection)===JSON.stringify(parts())
  apply.onclick=async()=>{
    if(writing||save.disabled)return
    if(!unchanged()){msg.textContent='Allocated parts changed. Run Price all parts again.';return}
    const chosen=entries.filter(x=>x.box.checked&&!x.box.disabled)
    if(!chosen.length)return
    for(const x of chosen){
      if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(x.amount.value)){
        msg.textContent='Enter a valid GBP unit price for '+x.r.id
        x.amount.focus();return
      }
      x.cost=Number(x.amount.value).toFixed(2)
    }
    if(!confirm('Update HedgeDoc inventory unit prices?\n'+chosen.map(x=>x.r.id+'   '+money(x.r.price)+' → £'+x.cost).join('\n')))return
    writing=save.disabled=start.disabled=refresh.disabled=true
    for(const x of entries)x.amount.disabled=x.box.disabled=true
    count()
    let saved=0
    try{
      for(const x of chosen){
        if(!unchanged())throw Error('Allocation changed.')
        const {alias,revision,id}=x.r
        msg.textContent='Saving '+id+' · '+(saved+1)+' of '+chosen.length
        const response=await post('/api/inventory/cost',{alias,revision,cost:x.cost})
        if(!response.ok)throw Error('Cannot verify '+id)
        x.saved=true;x.box.checked=false;saved++
        sync(x.r,Math.round(Number(x.cost)*100));estimate();allocationOverview()
        x.detail.textContent='Saved in HedgeDoc · £'+x.cost
      }
      msg.textContent=saved+' saved in HedgeDoc. Use Save build to update the build note.'
    }catch(e){
      msg.textContent=saved+' confirmed. Stopped at '+chosen[saved]?.r.id+'. '+e.message+' Check Inventory and run Price all parts again before retrying.'
      actions.hidden=true
    }finally{
      writing=save.disabled=start.disabled=refresh.disabled=false
      for(const x of entries)x.amount.disabled=x.box.disabled=actions.hidden||!!x.saved
      count()
    }
  }
  try{const saved=JSON.parse(sessionStorage.getItem(key));if(saved?.job)run(saved)}catch{}
}
function script(d){
  const json=x=>JSON.stringify(x).replace(/</g,'\\u003c')
  return '<script>('+mount.toString()+')('+json(d.id)+','+json(d.revision)+')</script>'
}
module.exports={panel,script,mount}
