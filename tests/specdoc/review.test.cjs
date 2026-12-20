'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {setImmediate:tick}=require('node:timers/promises')
const fs=require('node:fs')
const audit=require('../../hd2-board/inventory-review')
const flow=require('../../hd2-board/discovery-review')
const discovery=require('../../hd2-board/discovery')
const inv=require('../../hd2-adapter/inventory-adapter')
const hermes='user@lab.invalid'
const cpu={category:'CPU',product:'Intel(R) Core(TM) i5-6500 CPU @ 3.20GHz',model:'i5-6500',qty:1,serials:[]}
const memory={category:'Memory',product:'Hynix 8GB DDR4',model:'HMA81GU6DJR8N-XN',qty:2,serials:['DEMO1111','DEMO2222']}
const cpuItem={category:'processor',inventoryId:'HP-000017',product:'Intel Core i5 6500',quantity:1,available:0}
const ramItem={category:'memory',inventoryId:'HP-000040',product:'8 GB DIMM',manufacturerModel:'HMA81GU6DJR8N-XN',quantity:1,available:1,serialNumber:'DEMO1111'}
const missing=async prompt=>'REVIEW_RESULT: '+JSON.stringify(JSON.parse(prompt.split(' Components: ').at(-1).split(' Inventory: ')[0]).map(({index})=>({index,status:'missing',ids:[]})))
const wait=async(jobs,id)=>{
  for(let i=0;i<200;i++){
    const job=jobs.get(id)
    if(job.state!=='running')return job
    await tick()
  }
  throw Error('Job did not finish')
}
function harness(items,parts=[cpu,memory]){
  const jobs=new Map(),scan={state:'done'},commands=[]
  jobs.set('scan',scan)
  const run=async(job,host,cmd)=>{
    commands.push(cmd)
    if(cmd.includes('--skills hp-product-label'))return 'Created'
    return missing(cmd)
  }
  const load=async()=>({items:items.map(x=>({...x}))})
  return {jobs,commands,load,scan,run,async start(){await flow.scan(scan,await load(),parts,hermes,run,s=>s)},
    async request(action,data={},fetch=load,call=run){
      const {id}=flow.missing({id:'scan',action,...data},fetch,hermes,jobs,call,s=>s)
      return wait(jobs,id)
    }}
}

test('model, part, spare, assembly, CT and alias checks override false missing claims',async()=>{
  let calls=0
  const parts=[cpu,{category:'Motherboard',model:'8299',product:'HP 8299',qty:1},
    {category:'Storage',model:'WDC PC SN720 SDAPNTW-256G-1006',product:'WDC PC SN720',qty:1},
    {category:'Chassis',model:'HP EliteDesk 800 G3 SFF',product:'HP EliteDesk 800 G3 SFF',qty:1}]
  const items=[cpuItem,{inventoryId:'HP-000037',category:'system board',product:'HP 8299'},
    {inventoryId:'HP-000033',category:'SSD',manufacturerModel:'SDAPNTW-256G-1006'},
    {inventoryId:'HP-000036',category:'case',product:'HP EliteDesk 800 G3 SFF'}]
  const decisions=await audit.review(parts,items,async p=>{calls++;return missing(p)})
  assert.equal(calls,0)
  assert.deepEqual(decisions.map(d=>d.hits[0].inventoryId),items.map(x=>x.inventoryId))
  assert.ok(!decisions.some(d=>d.status==='missing'))
  assert.equal(audit.matchesFor(decisions).length,0)
  for(const key of ['spareNumber','partNumber','assemblyNumber','manufacturerModel','labelEvidence']){
    const d=audit.localCheck(memory,[{...ramItem,serialNumber:null,manufacturerModel:'',[key]:'HMA81GU6DJR8N-XN'}])
    assert.ok(d && d.status!=='missing')
  }
  assert.equal(audit.localCheck({...memory,qty:1,serials:['DEMO1111']},[{...ramItem,serialNumber:null,ctNumber:'demo-1111'}]).status,'existing')
  assert.equal(audit.localCheck(cpu,[{...cpuItem,product:'Intel i5-6500T'}]),null)
})

test('two DIMMs, partial coverage, conflicting or repeated serials, allocated stock',()=>{
  const one=audit.localCheck(memory,[ramItem])
  assert.equal(one.status,'review')
  assert.deepEqual(audit.matchesFor([one]),[])
  const second={...ramItem,inventoryId:'HP-000041',serialNumber:'DEMO2222'}
  const both=audit.localCheck(memory,[ramItem,second])
  assert.equal(both.status,'existing')
  assert.deepEqual(audit.matchesFor([both]).map(x=>x.qty),[1,1])
  assert.equal(audit.localCheck(memory,[ramItem,{...second,serialNumber:'DEMO1111'}]).status,'review')
  assert.equal(audit.localCheck(memory,[{...ramItem,serialNumber:'OTHER333'}]).status,'review')
  assert.deepEqual(audit.matchesFor([audit.localCheck(cpu,[cpuItem])]),[])
  assert.equal(audit.coalesce([memory,memory])[0].qty,2)
  assert.equal(audit.coalesce([{...memory,qty:1,serials:['DEMO1111']},{...memory,qty:1,serials:['DEMO2222']}])[0].qty,2)
})

test('no false proposals on invalid, incomplete or uncertain replies',async()=>{
  for(const response of ['', 'REVIEW_RESULT: []','REVIEW_RESULT: [0]','REVIEW_RESULT: [{"index":0,"status":"missing","ids":["HP-000017"]}]','REVIEW_RESULT: [{"index":0,"status":"existing","ids":["HP-987654"]}]']){
    assert.equal((await audit.review([cpu],[],async()=>response))[0].status,'review')
  }
  const held=await audit.review([cpu],[ramItem],async()=>{throw Error('timeout')})
  assert.equal(held[0].status,'review')
  assert.throws(()=>audit.validate({items:[],failed:1}),/Incomplete/)
  assert.throws(()=>audit.validate({items:[ramItem,ramItem]}),/duplicate/)
  assert.throws(()=>audit.validate({items:[{}]}),/Missing/)
})

test('read-only Hermes review is batched by four, contains inventory, excludes private identifiers',async()=>{
  const parts=Array.from({length:9},(_,i)=>({...cpu,model:'i7-8'+i+'00',product:'Intel CPU '+i}))
  const sizes=[],prompts=[]
  const out=await audit.review(parts,[ramItem],async p=>{
    prompts.push(p)
    sizes.push(JSON.parse(p.split(' Components: ')[1].split(' Inventory: ')[0]).length)
    return missing(p)
  })
  assert.deepEqual(sizes,[4,4,1])
  assert.ok(prompts.every(p=>p.includes('HP-000040')&&!p.includes('DEMO1111')))
  assert.ok(out.every(d=>d.status==='missing'))
})

test('current notes filter the proposals and a new note between review and approval prevents creation',async()=>{
  const items=[cpuItem],h=harness(items)
  await h.start()
  const p=await h.request('plan')
  assert.equal(p.state,'done')
  assert.equal(p.proposals.length,1)
  assert.equal(p.proposals[0].category,'Memory')
  assert.equal(p.inventoryReview[0].records[0].available,0)
  await assert.rejects(h.request('create',{planId:'stale',selected:[0]}),/review changed/)
  await assert.rejects(h.request('create',{planId:p.planId,selected:[1]}),/Select reviewed/)
  items.push(ramItem)
  const made=await h.request('create',{planId:p.planId,selected:[0]})
  assert.equal(made.state,'done')
  assert.match(made.report,/Skipped.*HP-000040/)
  assert.equal(made.newItems.length,0)
  assert.equal(h.commands.filter(x=>x.includes('--skills')).length,0)
})

test('exactly one approved creation, no unrelated auto-selection, no replay',async()=>{
  const items=[cpuItem],h=harness(items)
  await h.start()
  const p=await h.request('plan')
  let writes=0,fresh=0
  const load=async flag=>{if(flag)fresh++;return h.load()}
  const run=async(j,host,cmd)=>{
    if(cmd.includes('--skills hp-product-label')){
      writes++
      assert.ok(!cmd.includes('i5-6500'))
      items.push({...ramItem,serialNumber:'DEMO1111, DEMO2222',available:2,quantity:2},
        {...cpuItem,inventoryId:'HP-000042',product:'Unrelated'})
      return 'Created'
    }
    return missing(cmd)
  }
  const r=await h.request('create',{planId:p.planId,selected:[0,0]},load,run)
  assert.equal(r.state,'done')
  assert.equal(fresh,1)
  assert.equal(writes,1)
  assert.equal(r.newItems.length,1)
  assert.equal(r.newItems[0].recommendedQty,2)
  assert.equal(r.newItems[0].autoSelect,true)
  await assert.rejects(h.request('create',{planId:p.planId,selected:[0]}),/already attempted/)
})

test('read failure before approval never starts the skill',async()=>{
  const h=harness([cpuItem])
  await h.start()
  const p=await h.request('plan')
  const r=await h.request('create',{planId:p.planId,selected:[0]},async()=>({items:[],failed:1}))
  assert.equal(r.state,'error')
  assert.ok(!h.commands.some(c=>c.includes('--skills')))
})

test('private identifiers are confined to discovery, excluded copies stay out, malformed notes block writes',async()=>{
  const ctx={HD2_URL:'http://example.invalid',normalizeTags:t=>t,primaryAlias:n=>n.id,hdFetchJson:async path=>({content:
    path.endsWith('/bad')?'Unknown note':path.endsWith('/wiki')?'---\ntags: [memex-wiki]\n---\n# HP-000040':
      '---\ntags: [inventory]\n---\n# Example RAM\n**Inventory ID:** HP-000040\n| Serial number | DEMO1111 |\n| CT number | LABEL333 |\n| Quantity | 1 |\n- **Raw label text:** part HMA81GU6DJR8N-XN'})}
  const list=['hp-000040','wiki','bad'].map(id=>({id,tags:['inventory']}))
  const data=await inv.load({...ctx,discoveryIdentity:true},list)
  assert.equal(data.items.length,1)
  assert.equal(data.failed,1)
  assert.equal(data.items[0].ctNumber,'LABEL333')
  assert.equal(data.items[0].serialNumber,'DEMO1111')
  assert.ok(!JSON.stringify(await inv.load(ctx,list)).includes('DEMO1111'))
})

test('DMI board serial extraction and client script syntax',()=>{
  const hw=discovery.components('board_name:\n8299\nHandle 0x0008\nBase Board Information\n Manufacturer: HP\n Serial Number: BOARD777\nHandle 0x0003\nMemory Device\n Size: 8 GB\n Serial Number: MEM777\n Part Number: HMA81GU6DJR8N-XN\n')
  assert.deepEqual(hw.find(x=>x.category==='Motherboard').serials,['BOARD777'])
  const html=fs.readFileSync(__dirname+'/../../hd2-board/discovery.html','utf8')
  new Function(html.split('<script>')[1].split('</script>')[0])
})

test('partial GPU and DIMM names go to manual review',()=>{
  const gpu={category:'GPU',model:'NVIDIA Corporation GP100GL [Tesla P100 PCIe 16GB]',product:'NVIDIA accelerator',qty:1}
  assert.equal(audit.localCheck(gpu,[{category:'graphics card',product:'NVIDIA Tesla P100 16GB'}]).status,'review')
  const dimm={...memory,product:'Hynix/Hyundai HMA81GU6DJR8N-XN 8 GB DDR4'}
  assert.equal(audit.localCheck(dimm,[{category:'RAM',product:'SK Hynix DDR4 8GB'}]).status,'review')
})
