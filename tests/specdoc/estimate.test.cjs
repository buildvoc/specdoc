const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const board = require('../../hd2-board/inventory-board')
const adapter = require('../../hd2-adapter/inventory-adapter')
const live = require('../../hd2-adapter/task-realtime')
const fixture = '---\nstatus: required\nquantity_required: 1\nquantity: 0\nestimated_unit_cost: null\nunit_cost: null\ncurrency: GBP\n---\n# HP L76557-001 400 W power supply\n'
function make(text=fixture) {
  const note={id:'req-1',tags:['required']}
  const thisContext={text,includeRequired:true,HD2_URL:'http://example.test',normalizeTags:x=>x,primaryAlias:n=>n.primaryAlias,
    async hdFetchJson(path){return path.endsWith('/me/notes')?[note]:{content:thisContext.text}}}
  return thisContext
}
test('required asking price prefilled, confirmed, saved once and refreshed without stock changes',async t=>{
  const ctx=make()
  const data=await adapter.load(ctx)
  const link=board.page(data,new URLSearchParams()).match(/href="([^"]*mode=price[^"]*)"/)[1]
  const p=new URL(link.replaceAll('&amp;','&'),ctx.HD2_URL).searchParams
  const html=require('../../hd2-board/inventory-price-page').page()
  let writes=0,confirmed=false
  const nodes={},el=id=>nodes[id]??={parentElement:{firstChild:{}},style:{},replaceChildren(){},append(){}}
  const env=vm.createContext({el,p,product:p.get('product'),confirm:()=>confirmed,
    validated:[],groups:{sold:[],asking:[96.23]},fetch:async(url,opts)=>{
      assert.equal(url,'/api/inventory/cost')
      const result=await adapter.updateCost(ctx,JSON.parse(opts.body),'session')
      return {ok:true,json:async()=>result}
    }})
  t.mock.method(live,'writeRealtime',async args=>{
    writes++
    assert.equal(args.noteId,'req-1')
    assert.equal(args.cookie,'session')
    assert.equal(live.simulate(args.before,args.edits),args.after)
    ctx.text=args.after
  })
  vm.runInContext(html.slice(html.indexOf('const purchase='),html.indexOf('const component=')),env)
  vm.runInContext(html.slice(html.indexOf('const medianOf='),html.indexOf('const stats=data.audit')),env)
  assert.equal(el('amount').value,'96.23')
  assert.equal(el('apply').disabled,false)
  await el('apply').onclick()
  assert.equal(writes,0)
  confirmed=true
  await el('apply').onclick()
  assert.equal(writes,1)
  assert.equal(ctx.text,fixture.replace('estimated_unit_cost: null','estimated_unit_cost: 96.23'))
  const refreshed=await adapter.load(ctx)
  assert.equal(refreshed.required[0].estimate,96.23)
  assert.equal(refreshed.items.length,0)
  await assert.rejects(adapter.updateCost(ctx,{...Object.fromEntries(p),cost:'55'}),/changed/)
})
test('reject foreign, closed, malformed, non-GBP and duplicate fields',async()=>{
  for(const [from,to] of [['GBP','USD'],['required','fulfilled'],['null','pending'],['null','null\nestimated_unit_cost: 12']]){
    const ctx=make(fixture.replace(from,to))
    const item=(await adapter.load(ctx)).required[0]
    const payload={kind:'required',alias:'req-1',revision:item?.revision,cost:'12.00'}
    await assert.rejects(adapter.updateCost(ctx,payload),/GBP|changed|Unsupported|Ambiguous/)
    await assert.rejects(adapter.updateCost(ctx,{...payload,alias:'foreign'}),/owned/)
  }
})
test('insert missing estimate in ordered CRLF, reject bad cost',()=>{
  const {estimateEdit}=require('../../hd2-adapter/required-estimate')
  const before='---\r\nstatus: ordered\r\n---\r\n# GPU'
  assert.equal(live.simulate(before,[estimateEdit(before,'0')]),before.replace('ordered','ordered\r\nestimated_unit_cost: 0.00'))
  assert.throws(()=>estimateEdit(before,'-1'))
})
function costScript(html) {
  // Some installations append the removal dialog inside the cost editor's script.
  const registrations = []
  for (const [,source] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    for (const start of source.matchAll(/document\.querySelectorAll\(\s*['"]\.cost-edit['"]\s*\)\s*\.forEach\(/g)) {
      const tail=source.slice(start.index)
      for (const end of tail.matchAll(/\)\s*\)/g)) {
        const code=tail.slice(0,end.index+end[0].length)
        if (!code.includes('/api/inventory/cost')) continue
        try { new vm.Script(code) } catch { continue }
        registrations.push(code)
        break
      }
    }
  }
  assert.equal(registrations.length,1,'Expected one Inventory cost editor')
  return registrations[0]
}
test('cost handler works alongside stock removal in the same script or a separate script',async()=>{
  const page=board.page(await adapter.load(make()),new URLSearchParams())
  const editor=costScript(page)
  const dialog="document.getElementById('stockRemoval')"
  const scripts='<script>'+dialog+'</script><script>'+dialog+';'+editor+';'+dialog+'</script>'
  const handler=costScript(scripts)
  assert.match(handler,/b\.dataset\.kind/)
  assert.ok(!handler.includes('stockRemoval'))
  let registered=0
  vm.runInNewContext(handler,{document:{querySelectorAll:()=>[{addEventListener:()=>registered++}]}})
  assert.equal(registered,1)
})
test('Edit cost reuses the stock prompt, cancels, saves and clears only the estimate',async t=>{
  const ctx=make(fixture.replace('estimated_unit_cost: null','estimated_unit_cost: 96.23'))
  t.mock.method(live,'writeRealtime',async args=>{ctx.text=live.simulate(args.before,args.edits)})
  let requests=0,reloads=0
  async function click(answer,expected) {
    const html=board.page(await adapter.load(ctx),new URLSearchParams())
    const button=html.match(/<button [^>]*data-kind="required"[^>]*>Edit cost<\/button>/)[0]
    assert.ok(!button.includes('disabled'))
    assert.ok(html.indexOf(button)<html.indexOf('>Check Price<'))
    const dataset=Object.fromEntries(Array.from(button.matchAll(/data-(\w+)="([^"]*)"/g),m=>[m[1],m[2]]))
    let handler
    const b={dataset,addEventListener:(type,fn)=>{handler=fn}}
    vm.runInNewContext(costScript(html),{
      document:{querySelectorAll:s=>s==='.cost-edit'?[b]:[]},
      prompt:(msg,value)=>{assert.match(msg,/Estimated/);assert.equal(value,expected);return answer},
      location:{reload:()=>reloads++}, alert:assert.fail,
      fetch:async(url,opts)=>{
        requests++
        assert.equal(url,'/api/inventory/cost')
        const input=JSON.parse(opts.body)
        assert.equal(input.kind,'required')
        const result=await adapter.updateCost(ctx,input,'session')
        return {ok:true,json:async()=>result}
      }
    })
    await handler()
  }
  await click(null,'96.23')
  assert.equal(requests,0)
  await click(' 25.64 ','96.23')
  assert.equal(ctx.text,fixture.replace('estimated_unit_cost: null','estimated_unit_cost: 25.64'))
  await click('','25.64')
  assert.equal(ctx.text,fixture)
  assert.equal(requests,2)
  assert.equal(reloads,2)
})
test('stock edit keeps original payload and foreign currency estimates are disabled',async()=>{
  const data=await adapter.load(make(fixture.replace('GBP','USD')))
  const html=board.page(data,new URLSearchParams())
  assert.match(html,/data-kind="required"[^>]* disabled>Edit cost/)
  let handler,body
  const b={dataset:{alias:'hp-000011',revision:'abc',cost:'10'},addEventListener:(_,fn)=>{handler=fn}}
  vm.runInNewContext(costScript(html),{
    document:{querySelectorAll:s=>s==='.cost-edit'?[b]:[]},
    prompt:(msg,value)=>{assert.match(msg,/blank = unknown/);assert.equal(value,'10');return '12.42'},
    location:{reload(){}},alert:assert.fail,
    fetch:async(url,opts)=>{body=JSON.parse(opts.body);return {ok:true,json:async()=>({ok:true})}}
  })
  await handler()
  assert.deepEqual(body,{alias:'hp-000011',revision:'abc',cost:'12.42'})
})
