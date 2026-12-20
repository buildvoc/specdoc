'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setImmediate: tick } = require('node:timers/promises')
const { createTraffic, createInventoryViews, rateLimit, secondsUntilRetry } = require('../../hd2-adapter/hedgedoc-traffic')
const { stage, readInventory, adapterRateLimit } = require('../../hd2-board/discovery-wait')
const builds = require('../../hd2-adapter/builds-adapter')
const { load: inventoryLoad } = require('../../hd2-adapter/inventory-adapter')

test('Retry-After, reset, millisecond TTL and message-only responses', () => {
  const h = fields => new Headers(fields)
  assert.equal(secondsUntilRetry(h({'retry-after':'173','ratelimit-reset':'11'}), '{}'), 173)
  assert.equal(secondsUntilRetry(h({'retry-after':'Fri, 18 Dec 2026 12:00:06 GMT'}), '', Date.parse('Fri, 18 Dec 2026 12:00:00 GMT')), 6)
  assert.equal(secondsUntilRetry(h({'x-ratelimit-reset':'103'}), '{}'), 103)
  assert.equal(secondsUntilRetry(h(), '{"expiresIn":145210}'), 146)
  assert.equal(secondsUntilRetry(h(), '{"message":"Rate limit exceeded. Please try again later (3 minutes)."}'), 211)
  assert.equal(secondsUntilRetry(h(), 'Bad Gateway'), 300)
  const err = adapterRateLimit(new Response(null, {headers:{'retry-after':'81'}}),'SECRET')
  assert.equal(err.statusCode,429)
  assert.equal(err.retryAfterSeconds,81)
  assert.ok(!err.message.includes('SECRET'))
})

test('one cooldown across queued calls, maximum two active, no network retries', async () => {
  let time=0, calls=0, running=0, peak=0
  const q=createTraffic({now:()=>time})
  const start=async()=>{
    calls++
    peak=Math.max(peak,++running)
    await tick()
    running--
    return new Response('private data',{status:429,headers:{'retry-after':'180'}})
  }
  const res=await Promise.allSettled(Array.from({length:12},()=>q.request(start)))
  assert.equal(peak,2)
  assert.equal(calls,2)
  assert.ok(res.every(x=>x.status==='rejected'&&x.reason.retryAfterSeconds===180&&!x.reason.message.includes('private')))
  time+=179000
  await assert.rejects(q.request(start),e=>e.statusCode===429&&e.retryAfterSeconds===1)
  assert.equal(calls,2)
  time+=1000
  const ok=await q.request(async()=>new Response('fine'))
  assert.equal(ok.text,'fine')
})

test('a known low remaining allowance prevents starting a four-call private build',async()=>{
  let attempts=0
  const q=createTraffic()
  await q.request(async()=>new Response('[]',{headers:{'ratelimit-remaining':'3','ratelimit-reset':'60'}}))
  await assert.rejects(q.request(async()=>{attempts++},4),e=>e.statusCode===429)
  assert.equal(attempts,0)
})

test('countdown, bounded automatic GET resumption, cancellation and partial reads',async()=>{
  let time=0, attempts=0
  const job={state:'running',stage:'Reading'}
  const sleep=async ms=>{
    assert.match(stage(job,time),/Resuming in/)
    time+=ms
  }
  const value=await readInventory(job,async()=>{
    if(!attempts++)throw rateLimit(180)
    return {items:['ok']}
  },{now:()=>time,sleep})
  assert.equal(value.items[0],'ok')
  assert.ok(time>=180000 && time<182000)
  assert.equal(attempts,2)
  assert.equal(stage(job),'Reading')
  attempts=0
  await assert.rejects(readInventory(job,async()=>{attempts++;throw rateLimit(1)},{now:()=>time,sleep}),e=>e.statusCode===429)
  assert.equal(attempts,4)
  await assert.rejects(readInventory(job,async()=>({items:[],failed:1})),/incomplete/)
  attempts=0
  await assert.rejects(readInventory(job,async()=>{attempts++;throw rateLimit(180)},{sleep:async()=>{job.cancelled=true}}),/Cancelled/)
  assert.equal(attempts,1)
})

function fixture () {
  const notes=new Map(), calls=[]
  const add=(id,tags,content,updatedAt='2026-12-18T08:00:00Z')=>{
    notes.set(id,{meta:{primaryAlias:id,title:id,tags,updatedAt},content})
  }
  const part=(id,qty=1,stamp)=>add(id,['inventory'],'---\ninventory_id: '+id.toUpperCase()+'\nquantity: '+qty+'\nunit_cost: 12.00\n---\n# Part',stamp)
  const ctx={HD2_URL:'http://localhost',normalizeTags:v=>v,primaryAlias:v=>v.primaryAlias,hdFetchJson:async path=>{
    calls.push(path)
    if(path==='/api/v2/me/notes')return Array.from(notes.values(),v=>v.meta)
    const id=path.split('/').pop()
    assert.ok(notes.has(id),'Unknown note')
    return {content:notes.get(id).content,metadata:{permissions:{publiclyVisible:false}}}
  }}
  return {ctx,add,part,calls,notes}
}

test('one owned list, no spec requests in discovery, shared reads and live allocation checks',async()=>{
  let time=0
  const v=createInventoryViews({now:()=>time})
  const {ctx,add,part,calls,notes}=fixture()
  for(let i=1;i<=38;i++)part('hp-'+String(i).padStart(6,'0'))
  for(let i=0;i<90;i++)add('spec-'+i,['spec'],'---\nkind: top-level\n---\n# Specification')
  add('hp-999998',['inventory','memex-wiki'],'ignore')
  add('hp-999999',['inventory','memex-source-summary'],'ignore')
  add('build-ab',['build'],'---\ntitle: test\n---\n| HP-000001 | CPU | 1 | 12 | Reserved |')
  const read=()=>v.view('discovery',readItem=>builds.load({...ctx,skipSpecs:true,readItem}))
  const [first,same]=await Promise.all([read(),read()])
  assert.equal(first,same)
  assert.equal(first.items.length,38)
  assert.equal(first.items[0].available,0)
  assert.equal(first.specs.length,0)
  assert.equal(calls.length,40)
  assert.equal(calls.filter(p=>p.endsWith('/me/notes')).length,1)
  calls.length=0
  await read()
  assert.equal(calls.length,2)
  calls.length=0
  part('hp-000001',3,'2026-12-18T08:30:00Z')
  part('hp-000039')
  notes.delete('hp-000002')
  const next=await read()
  assert.equal(next.items[0].available,2)
  assert.equal(next.items.length,38)
  assert.equal(next.items.at(-1).inventoryId,'HP-000039')
  assert.equal(calls.length,4)
  calls.length=0
  time=91000
  await read()
  assert.equal(calls.length,40)
  const full=await builds.load(ctx)
  assert.equal(full.specs.length,90)
  calls.length=0
  part('hp-000001',1,'2026-12-18T08:30:00Z')
  await assert.rejects(builds.create(ctx,{name:'PC',os:'Linux',rate:'0',profit:'0',parts:[{id:'HP-000001',qty:1}],specs:[]}),/Insufficient stock/)
  assert.equal(calls.length,40)
})

test('a 429 in a note body propagates and resumes with metadata revalidation',async()=>{
  const {ctx,part,calls}=fixture()
  for(let i=1;i<=8;i++)part('hp-'+i)
  let time=0,once=true
  const original=ctx.hdFetchJson
  ctx.hdFetchJson=async path=>{
    if(once && path.endsWith('/hp-5')){once=false;throw rateLimit(180)}
    return original(path)
  }
  const v=createInventoryViews({now:()=>time})
  const read=()=>v.view('discovery',readItem=>builds.load({...ctx,skipSpecs:true,readItem}))
  await assert.rejects(read(),e=>e.statusCode===429)
  time+=181000
  part('hp-1',4,'2026-12-18T09:00:00Z')
  const data=await read()
  assert.equal(data.items.length,8)
  assert.equal(data.items[0].quantity,4)
  assert.equal(calls.filter(x=>x.endsWith('/hp-2')).length,1)
  assert.equal(calls.filter(x=>x.endsWith('/me/notes')).length,2)
  v.invalidate()
  await v.view('inventory',readItem=>inventoryLoad({...ctx,readItem}))
  assert.equal(calls.filter(x=>x.endsWith('/hp-2')).length,2)
})

test('private build create reads selected specs only and never replays a failed POST', async()=>{
  const {ctx,add,part,calls,notes}=fixture()
  part('hp-000001')
  add('spec-good',['spec'],'---\nkind: top-level\n---\n# Chosen\n## Specifications\nexcluded')
  add('spec-other',['spec'],'---\nkind: top-level\n---\n# Other')
  const input={name:'PC',os:'Linux',rate:'0',profit:'0',parts:[{id:'HP-000001',qty:1}],specs:['spec-good']}
  const writes=[]
  ctx.write=async(method,path,body)=>{
    writes.push([method,path,body])
    if(method==='POST')add(path.split('/').pop(),['build'],body)
  }
  const out=await builds.create(ctx,input)
  assert.ok(out.id.startsWith('build-'))
  assert.ok(!calls.some(x=>x.endsWith('/spec-other')))
  assert.deepEqual(writes.map(x=>x[0]),['POST','PUT','PUT'])
  assert.equal(JSON.parse(writes[1][2]).newPubliclyVisible,false)
  assert.ok(writes[2][2].includes('Chosen')&&!writes[2][2].includes('excluded'))
  notes.delete(out.id)
  let count=0
  ctx.write=async()=>{count++;throw rateLimit(180)}
  await assert.rejects(builds.create(ctx,input),e=>e.statusCode===429)
  assert.equal(count,1)
})

test('145 items span a 100-call window without a second full scan',async()=>{
  const {ctx,part,calls}=fixture()
  for(let i=1;i<=145;i++)part('hp-'+String(i).padStart(6,'0'))
  const original=ctx.hdFetchJson
  let now=0, backoffs=0, issued=0
  const traffic=createTraffic({now:()=>now})
  const views=createInventoryViews({now:()=>now})
  ctx.hdFetchJson=async path=>{
    const result=await traffic.request(async()=>{
      const quota=100-(++issued)
      return new Response(JSON.stringify(await original(path)),{
        headers:{'ratelimit-remaining':String(Math.max(0,quota)),'ratelimit-reset':'300'},
        status:quota<0?429:200
      })
    })
    return JSON.parse(result.text)
  }
  const data=await readInventory({state:'running',stage:'Reading'},()=>views.view('discovery',
    readItem=>builds.load({...ctx,readItem,skipSpecs:true})),{now:()=>now,sleep:async ms=>{
      now+=ms
      if(now>=300000&&!backoffs){backoffs++;issued=0}
    }})
  assert.equal(data.items.length,145)
  assert.equal(backoffs,1)
  assert.equal(calls.filter(p=>p.endsWith('/me/notes')).length,2)
  assert.equal(calls.filter(p=>p.endsWith('/hp-000001')).length,1)
  assert.ok(calls.length<=148)
})
