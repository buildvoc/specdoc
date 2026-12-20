// Exercise real SpecDoc HTTP handlers in a temp checkout. All connections are loopback.
// The processes for SSH and Hermes are test doubles. No external service is contacted.
'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const { EventEmitter,once }=require('node:events')
const http=require('node:http')
const cp=require('node:child_process')
const path=require('node:path')
const { setTimeout: sleep }=require('node:timers/promises')
const root=path.resolve(process.argv[2]||'.')
const files=p=>path.join(root,p)
const url=s=>'http://127.0.0.1:'+s.address().port
const servers=[]
async function runLocal(p) {
  const original=http.createServer
  let server
  try {
    http.createServer=(...args)=>{
      server=original(...args)
      server.listen=()=>http.Server.prototype.listen.call(server,0,'127.0.0.1')
      return server
    }
    require(files(p))
    servers.push(server)
    await once(server,'listening')
    return url(server)
  }finally{http.createServer=original}
}
test('board HTTP start, inventory first, market evidence, review and apply',async t=>{
 const spawn=cp.spawn
 t.after(()=>{cp.spawn=spawn;for(const s of servers){s.closeAllConnections();s.close()}})
 const writes=[],steps=[],revision='a'.repeat(64),id='build-'+'b'.repeat(16)
 const items=['CPU','8GB DDR4 HMA81GU6DJR8N-XN','8GB DDR4 HMA81GU6DJR8N-XN','Intel HD Graphics 530','SSD ABC123'].map((product,i)=>({product,inventoryId:'HP-'+i,alias:'hp-'+i,revision,currency:'GBP',unitCost:i===0?19.99:null,category:'test'}))
 const data={id,revision,items,labourCents:0,rate:'10',profit:'30',parts:items.map(x=>({id:x.inventoryId,qty:1}))}
 const adapter=http.createServer(async(req,res)=>{
   res.setHeader('content-type','application/json')
   if(req.url==='/api/builds?edit='+id)return res.end(JSON.stringify(data))
   assert.equal(req.url,'/api/inventory/cost')
   let raw='';for await(const b of req)raw+=b
   writes.push(JSON.parse(raw));res.end('{"ok":true}')
 })
 adapter.listen(0,'127.0.0.1');servers.push(adapter);await once(adapter,'listening')
 Object.assign(process.env,{SPECDOC_BOARD_SOURCE:url(adapter),SPECDOC_ENV_FILE:'/dev/null',SPECDOC_HERMES_HOST:'tester@example.invalid'})
 require.cache[files('hd2-board/critic-markup.js')]={exports:{},loaded:true}
 cp.spawn=(file,args)=>{
   assert.equal(file,'ssh')
   let cmd=args.at(-1),c=new EventEmitter(); c.stdin=new (require("stream").PassThrough)(); c.stdin.on("data",b=>{cmd+=b})
   c.stderr=new (require("stream").PassThrough)();c.stdout=new (require("stream").PassThrough)();c.kill=()=>{}
   setImmediate(()=>{
     let out
     if(cmd.includes('INVENTORY_RESULT:')){
       steps.push('inventory')
       const batch=JSON.parse(cmd.split(' Inventory: ').pop().slice(0,-1))
       out='INVENTORY_RESULT: '+JSON.stringify(batch.map(x=>({id:x.id,source:x.savedGBP===null?null:x.id})))
     }else{
       assert.match(cmd,/web_search_tool/)
       assert.ok(cmd.includes("site:aliexpress.com "))
       for(const county of ["Surrey","Hampshire","West Sussex","East Sussex","Berkshire","Buckinghamshire","Oxfordshire","Kent"])assert.ok(cmd.includes(county))
       steps.push('market')
       out='PRICE_RESULT: {"listings":[{"url":"https://www.vinted.co.uk/items/123456-test","title":"Test","price":10,"type":"asking"}]}'
     }
     c.stdout.emit('data',out);c.emit('close',0)
   });return c
 }
 const board=await runLocal('hd2-board/server.js')
 require(files('hd2-board/inventory-board.js')).authorized=req=>req.headers.authorization==='test-auth'
 const auth={authorization:'test-auth'}
 assert.equal((await fetch(board+'/api/builds/pricing')).status,401)
 assert.equal((await fetch(board+'/api/builds/pricing',{method:'POST',headers:auth})).status,403)
 const html=await(await fetch(board+'/?mode=builds&edit='+id,{headers:auth})).text()
 assert.ok(html.includes('price-all'),html.slice(0,100))
 class E{
   constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.textContent='';this.disabled=this.checked=false}
   append(...nodes){this.children.push(...nodes)}
   setAttribute(k,v){this[k]=v}
   addEventListener(){}
   replaceChildren(){this.children=[]}
 }
 const el=Object.fromEntries([...html.matchAll(/\bid="([-\w]+)"/g)].map(m=>[m[1],new E('div')]))
 const f=el.edit
 const boxes=items.map(x=>{const tr=new E('tr');tr.dataset.cents=x.unitCost?String(x.unitCost*100):'';tr.cells=Array.from({length:5},()=>new E('td'));tr.querySelector=()=>({value:'1'});return {value:x.inventoryId,closest:()=>tr,checked:true}})
 const button=new E('button')
 f.querySelector=()=>button;f.querySelectorAll=()=>boxes
 f.elements={rate:{value:'10'},hours:{value:'1'},profit:{value:'30'}}
 const ctx={URL,document:{getElementById:id=>el[id],createElement:t=>new E(t),querySelector:s=>s==='form'?f:el[s.slice(1)]},confirm:()=>true,setTimeout:fn=>setTimeout(fn,25),fetch:(u,o)=>fetch(board+u,{...o,headers:{...o.headers,...auth,origin:board}})}
 const vm=require('node:vm')
 for(const s of html.matchAll(/<script>([\s\S]*?)<\/script>/g))vm.runInNewContext(s[1],ctx)
 await el['price-all'].onclick()
 assert.equal(el['bp-status'].textContent,'Pricing complete')
 assert.deepEqual(steps,['inventory','inventory','market','market'])
 assert.deepEqual(writes,[])
 el['bp-select'].onclick()
 await el['bp-apply'].onclick()
 assert.deepEqual(writes.map(x=>x.alias),['hp-1','hp-2','hp-4'])
 assert.ok(writes.every(x=>x.cost==='10.00'&&x.revision===revision))
 assert.ok(el.sale.textContent.includes('£77.99'),el.sale.textContent)
 assert.equal(boxes[3].closest().dataset.cents,'')
 assert.ok(!button.disabled)

 const post=body=>fetch(board+'/api/inventory/price',{method:'POST',headers:{...auth,origin:board,'content-type':'application/json'},body:JSON.stringify(body)})
 const res=await post({action:'start',product:'Nvidia P2200 GPU'})
 assert.equal(res.status,202)
 const j=await res.json()
 await sleep(50)
 const result=await (await post({action:'status',jobId:j.jobId})).json()
 assert.equal(result.state,'done')
 assert.match(result.report,/PRICE_RESULT:/)
})
