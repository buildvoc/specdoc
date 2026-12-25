'use strict'
function panel(data,q,category,esc){
  const all=data.required||[]
  const rows=all.filter(x=>(!category||category===x.category)&&
    [x.status,x.product,x.category,x.manufacturer,x.brand,x.partNumber,x.alias].join(' ').toLowerCase().includes(q.trim().toLowerCase()))
  const lines=rows.map(x=>{
    const params=new URLSearchParams({mode:'price',product:x.product,category:x.category,manufacturer:x.manufacturer,brand:x.brand,part:x.partNumber,
      kind:'required',alias:x.alias,revision:x.revision,currency:x.currency,cost:x.estimate??''})
    const edit='<button type="button" class="cost-edit" data-kind="required" data-alias="'+esc(x.alias)+'" data-revision="'+esc(x.revision)+'" data-cost="'+esc(x.estimate??'')+'"'+(x.currency==='GBP' && x.alias && x.revision?'':' disabled')+'>Edit cost</button>'
    const cost=x.estimate==null?'Pending':x.currency+' '+x.estimate.toFixed(2)
    return '<tr><td><a target="_blank" rel="noopener noreferrer" href="'+esc(x.url)+'">'+esc(x.product)+'</a></td><td>'+esc(x.category)+'</td><td>'+x.quantityRequired+'</td><td>'+(x.status==='ordered'?'Ordered':'Required')+'</td><td>'+esc(cost)+'</td><td>'+edit+' <a href="/?'+esc(params.toString())+'">Check Price</a></td></tr>'
  }).join('')
  return '<section id="required-parts"><h2>Required parts ('+rows.length+')</h2><p>Planned purchases · excluded from available stock. Open a part to edit its HedgeDoc note.</p>'+
   (data.requiredErrors?'<p role="alert">'+data.requiredErrors+' purchase notes could not be read.</p>':'')+
   (rows.length?'<div class="table"><table><thead><tr><th>Product</th><th>Category</th><th>Needed</th><th>Status</th><th>Est. unit cost</th><th>Action</th></tr></thead><tbody>'+lines+'</tbody></table></div>':'<p>No matching purchase requests.</p>')+
   '</section><h2>Inventory stock</h2>'
}
module.exports={panel}
