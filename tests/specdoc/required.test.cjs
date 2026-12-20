const fixture="---\ntype: document\nokf_type: Concept\ntitle: \"Required - NVIDIA Tesla V100\"\ndescription: \"NVIDIA | GPU | Tesla V100 for a future build\"\ntags:\n  - \"hardware\"\n  - \"required\"\n  - \"gpu\"\nstatus: required\nsources: []\nquantity_required: 1\nquantity: 0\nbuild_id: null\nestimated_unit_cost: null\nunit_cost: null\ncurrency: GBP\n---\n\n# NVIDIA Tesla V100\n\n**Required** \u00b7 1 needed \u00b7 0 in stock\n\n## Product\n\n| Field | Value |\n|---|---|\n| Brand | NVIDIA |\n| Manufacturer | NVIDIA |\n| Category | GPU |\n| Model | Tesla V100 |\n| VRAM | To confirm |\n| Interface | To confirm |\n| Compatibility | Unverified |\n\n## Purchase\n\n| Field | Value |\n|---|---|\n| Target build | Unassigned |\n| Estimated unit price (GBP) | Pending research |\n| Listing | \u2014 |\n| Order reference | \u2014 |\n\n## Tasks\n\n- [ ] Confirm the target build, VRAM and interface (PCIe or SXM2).\n- [ ] Check fit, power and cooling requirements.\n- [ ] Check HedgeDoc inventory for a compatible card before buying.\n- [ ] Compare UK listings and record the chosen price and link.\n- [ ] Place the order and update the status to ordered.\n- [ ] On receipt, use /hp-product-label to record the card and actual cost.\n- [ ] Link the inventory note, allocate the card to the build and mark this request fulfilled.\n"
const test=require('node:test'),assert=require('node:assert/strict')
const adapter=require('../../hd2-adapter/inventory-adapter')
const board=require('../../hd2-board/inventory-board')
const notes=[
 {primaryAlias:'random-id',title:'NVIDIA Tesla V100',tags:['hardware','required','gpu']},
 {primaryAlias:'hp-000011',title:'HP-000011 - P100',tags:['inventory']},
 {primaryAlias:'duplicate',tags:['required','memex-source-summary']},
 {primaryAlias:'hidden',tags:['memex-wiki','required']},
 {primaryAlias:'ordered',title:'Ordered - GPU',tags:['ordered']},
 {primaryAlias:'done',tags:['required']},
 {primaryAlias:'extra',tags:['required','inventory']}]
const content={'random-id':fixture,'hp-000011':'---\ninventory_id: HP-000011\nquantity: 1\n---\n# P100',ordered:fixture.replace('status: required','status: ordered').replace('estimated_unit_cost: null','estimated_unit_cost: 125').replaceAll('V100','V200'),done:fixture.replace('status: required','status: fulfilled'),extra:fixture.replace('# NVIDIA Tesla V100','# <script>alert(1)</script>')}
function context(calls){
 return {includeRequired:true,primaryAlias:n=>n.primaryAlias,normalizeTags:t=>t,HD2_URL:'http://example.test',hdFetchJson:async path=>{
   calls.push(path)
   if(path.endsWith('/me/notes'))return notes
   return {content:content[path.split('/').pop()]}
 }}
}
test('exact V100 YAML, private note links, no stock allocation and price research only',async()=>{
 const calls=[],data=await adapter.load(context(calls))
 assert.equal(calls.filter(p=>p.endsWith('/me/notes')).length,1)
 assert.equal(calls.length,6)
 assert.equal(data.required.length,3)
 assert.deepEqual(data.items.map(x=>x.inventoryId),['HP-000011'])
 assert.equal(data.required[1].estimate,125)
 const page=board.page(data,new URLSearchParams('q=v100&category=GPU'))
 assert.match(page,/Required parts \(1\)/)
 assert.match(page,/http:\/\/example.test\/n\/random-id/)
 assert.match(page,/NVIDIA Tesla V100/)
 assert.match(page,/Needed/)
 assert.match(page,/Pending/)
 assert.match(page,/mode=price&amp;product=NVIDIA\+Tesla\+V100/)
 assert.doesNotMatch(page,/name="part"/)
 const all=board.page(data,new URLSearchParams())
 assert.match(all,/name="part" value="HP-000011"/)
 assert.match(all,/GBP 125.00/)
 assert.doesNotMatch(all,/<script>alert/)
 assert.match(all,/&lt;script&gt;/)
 new Function(all.split('<script>').pop().split('</script>')[0])
})
test('no extra request or allocation in builds',async()=>{
 const calls=[],ctx=context(calls)
 delete ctx.includeRequired
 const data=await adapter.load(ctx)
 assert.equal(data.required,undefined)
 assert.equal(calls.length,2)
 assert.equal(data.items.length,1)
})
test('title fallback, exclusion and 429 propagation',async()=>{
 const r=require('../../hd2-adapter/required-parts')
 assert.equal(r.candidate({title:'Required - NVIDIA Tesla V100'},[]),true)
 assert.equal(r.parse(fixture.replace('"hardware"','"memex-wiki"'),{},'x','',[]),null)
 const ctx=context([])
 ctx.hdFetchJson=async()=>{throw Object.assign(Error('limit'),{statusCode:429})}
 await assert.rejects(r.load(ctx,notes),/limit/)
})
