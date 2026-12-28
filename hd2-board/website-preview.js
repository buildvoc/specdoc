'use strict'
const fs=require('node:fs')
const path=require('node:path')
const prompt=`Build a responsive website for Cedar Street Bikes, an independent bike repair shop in Liphook, Hampshire. Use British English and prices in pounds. Make it easy to compare repairs, get a quote and book on a phone.

Offer a puncture repair (£15, 30 minutes), brake adjustment (£25, 30 minutes), gear tune (£30, 60 minutes), wheel truing (£35, 60 minutes), and a full service (£85, 120 minutes). Show what each includes. Let riders combine repairs, update the total price and duration instantly, and prevent double charging because a full service includes brake and gear adjustments. Explain any automatic changes.

Offer half-hour start times for the next seven opening days, Monday to Saturday, 09:00 to 17:00 UK time. Exclude past slots, Sundays and jobs that finish after closing. Recheck the slot whenever the repairs change. Ask for bike type, name and email. Validate entries, show an editable booking summary, then a demo confirmation with a reference. Prevent overlapping bookings during this page session.

Use original bicycle artwork, accessible keyboard controls, clear error messages and a mobile layout without horizontal scrolling. Keep all bookings in memory and use fictional details only.`
function advert(record){
  const seconds=record.calls[0].seconds
  const whole=Math.round(seconds)
  const elapsed=seconds<60?seconds.toFixed(1)+' seconds':Math.floor(whole/60)+' min '+whole%60+' sec'
  const name=record.publicName||'This PC'
  return name+' built this Liphook bike repair website demo in '+elapsed+' using local AI.\n\nThe brief was to show repair prices, calculate a quote and offer available booking times.\n\nThe test requested a single web page with simulated bookings. Time measured from sending the request to receiving the full response.'
}
const valid=id=>/^\d{13}-[\w-]{6}$/.test(id)
function links(id){
  if(!valid(id))return ''
  const a=(view,label)=>'<a target="_blank" rel="noopener noreferrer" href="/api/pocketflow-lab?'+view+'='+id+'">'+label+'</a>'
  return a('preview','View website & advert')+' · '+a('stats','Stats')+' · '+a('samples','Samples')
}
function serve(req,res,logs){
  const args=new URL(req.url,'http://localhost').searchParams
  const kind=['preview','frame','stats','samples'].find(k=>args.has(k))
  if(!kind)return false
  const id=args.get(kind)
  const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
    'Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()'}
  function send(code,type,data){
    res.writeHead(code,{...headers,'Content-Type':type+'; charset=utf-8'})
    res.end(data)
    return true
  }
  const missing=()=>send(404,'text/plain','Preview or measurements unavailable for this run.')
  if(!valid(id))return missing()
  const dir=path.join(logs,id)
  try {
    const record=JSON.parse(fs.readFileSync(path.join(dir,'result.json'),'utf8'))
    if(record.id!==id||!['website-v1','website-v2'].includes(record.workload))return missing()
    if(kind==='stats'||kind==='samples'){
      const file=kind==='stats'?'result.json':'sensors.jsonl'
      const data=fs.readFileSync(path.join(dir,file))
      headers['Content-Disposition']='attachment; filename="cedar-'+id+'-'+file+'"'
      return send(200,'application/octet-stream',data)
    }
    if(record.status!=='complete'||!record.websiteBytes)return missing()
    const policy="default-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; style-src 'unsafe-inline'; "
    if(kind==='frame'){
      headers['Content-Security-Policy']=policy+"sandbox allow-scripts; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; frame-ancestors 'self'; connect-src 'none'"
      return send(200,'text/html',fs.readFileSync(path.join(dir,'website.html')))
    }
    const copy=String(record.advert||'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    headers['Content-Security-Policy']=policy+"frame-src 'self'; frame-ancestors 'none'"
    headers['Cross-Origin-Opener-Policy']='same-origin'
    return send(200,'text/html',`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cedar Street Bikes · Website review</title>
<style>
body{margin:0;height:100dvh;display:flex;flex-direction:column;background:#e3e9ef;color:#13273a;font:15px system-ui}
header{background:white;padding:12px 16px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;border-bottom:1px solid #b9c9d4}
strong{margin-right:auto}label{cursor:pointer;padding:6px}a{color:#005caf}iframe{flex:1;min-height:0;width:100%;margin:auto;border:none;background:white}
body:has(#mobile:checked) iframe{max-width:390px}body:has(#tablet:checked) iframe{max-width:768px}
small{flex-basis:100%}</style>
<header><strong>Cedar Street Bikes · ${record.workload==='website-v2'?'Liphook v2':'Denver v1'}</strong>
<label><input name="size" type="radio" checked>Full width</label>
<label><input name="size" id="tablet" type="radio">Tablet</label>
<label><input name="size" id="mobile" type="radio">Phone</label>
<a href="/api/pocketflow-lab?stats=${id}">Run data</a>
<small>Demo only. Use fictional booking details. Check services, prices, turnaround times and booking confirmation.</small>
${record.workload==='website-v2'?'<details style="flex-basis:100%"><summary>Review the Liphook brief</summary>Check puncture + gear tune (£45, 90 min), full service + brakes (£85, 120 min), no full service after 15:00, no Sunday bookings, invalid email, overlapping slots and phone layout.</details>':''}
<details style="flex-basis:100%"><summary style="cursor:pointer">Advert text · select and copy after reviewing the website</summary>
<textarea aria-label="Advert copy" readonly style="width:100%;height:125px;font:inherit;box-sizing:border-box">${copy}</textarea></details></header>
<iframe title="Generated repair shop" sandbox="allow-scripts" referrerpolicy="no-referrer" src="/api/pocketflow-lab?frame=${id}"></iframe></html>`)
  }catch{return missing()}
}
module.exports={prompt,links,serve,advert}
