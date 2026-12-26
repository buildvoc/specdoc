'use strict'
const jobs=require('./price-jobs')
const quote=s=>"'"+s.replace(/'/g,"'\\''")+"'"

async function research(input,host,unitOnly=false,job){
 if(!input||typeof input.product!=='string'||!input.product.trim()||input.product.length>300||(input.partNumber!=null&&(typeof input.partNumber!=='string'||input.partNumber.length>200)))throw Object.assign(Error('Invalid component'),{statusCode:400})
 if(!/^[\w.-]+@[\w.-]+$/.test(host))throw Error('Invalid Hermes host')
 // Direct price worker. Inventory review still uses the original Hermes chat.
 const item={}
 for(const field of ['product','manufacturerModel','partNumber','brand','manufacturer','category','formFactor','interface','description']){
   if(typeof input[field]==='string')item[field]=input[field].replace(/[\u0000-\u001f]/g,' ').trim().slice(0,300)
 }
 const read=name=>require('node:fs').readFileSync(require('node:path').join(__dirname,name),'utf8')
 const source='worker='+JSON.stringify(read('price-worker.py'))+'\ncomponent='+JSON.stringify(JSON.stringify(item))+'\n'+read('price-launch.py')
 return jobs.enqueue(host,{source},job)
}
async function runPrompt(prompt,host,job){
 if(!/^[\w.][\w.-]*@[\w.-]+$/.test(host))throw Error('Invalid Hermes host')
 return jobs.enqueue(host,'/home/hp/.local/bin/hermes chat -q '+quote(prompt),job)
}
module.exports={research,quote,reviewInventory:runPrompt}
