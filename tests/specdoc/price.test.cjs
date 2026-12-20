const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs')
const html=require('../../hd2-board/inventory-price-page').page()
new Function(html.split('<script>')[1].split('</script>')[0])
assert.ok(!html.includes('Tool usage not confirmed'))
const render=html.slice(html.indexOf('const medianOf='),html.indexOf("}catch(e){el('status').textContent=e.message"))
for(const sold of [[],[11,16]]){
 const nodes={},el=id=>nodes[id]??={querySelector:el,replaceChildren(){},append(){}}
 const groups={sold,asking:[5,11,77,25,159]}
 const data={audit:{returned:50,candidates:9,selected:5,reasons:{Missing:41},rows:[]}}
 vm.runInNewContext(render,{el,validated:[],document:{createElement:()=>({})},groups,data,eligible:true,saved:false})
 assert.equal(el('amount').value,sold.length?'13.50':'25.00')
 assert.ok(el('median').textContent.includes('25.00'))
 assert.ok(el('skills').textContent.includes('41 filtered'))
 assert.ok(el('skills').textContent.includes('4 excluded in review'))
}
for(const product of ['NVIDIA Tesla V100','GPU & CPU']){
 const links=[]
 vm.runInNewContext(html.slice(html.indexOf('const marketplace='),html.indexOf('const fbTerm=')),{product,el:()=>({append:a=>{if(a.href)links.push(a.href)}}),document:{createElement:()=>({})}})
 assert.equal(links.at(-1),'https://www.facebook.com/marketplace/category/search/?query='+(product.includes('V100')?'v100-ai':'GPU%20%26%20CPU'))
}
{
 const nodes={},el=id=>nodes[id]??={style:{},replaceChildren(){},append(){}}
 const validated=[{variant:'PCIe 16GB',price:100,type:'asking'},{variant:'PCIe 32GB',price:400,type:'asking'}]
 vm.runInNewContext(html.slice(html.indexOf('const medianOf='),html.indexOf('const stats=data.audit')),{el,validated,Option:function(){},groups:{sold:[],asking:[100,400]},eligible:true,saved:false})
 assert.ok(el('apply').disabled)
 assert.match(el('median').textContent,/100\.00.*\n.*400\.00/)
 el('variant-choice').value='PCIe 32GB'
 el('variant-choice').onchange()
 assert.equal(el('amount').value,'400.00')
}
