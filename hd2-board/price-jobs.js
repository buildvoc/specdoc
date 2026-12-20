'use strict'
const {randomUUID}=require('node:crypto')
const {spawn}=require('node:child_process')
const configured=Number(process.env.SPECDOC_PRICE_TIMEOUT_SECONDS)
const seconds=Number.isInteger(configured)&&configured>=60&&configured<=3600?configured:300
const pending=[],jobs=new Map()
let active=false
const fail=(message,statusCode)=>Object.assign(Error(message),{statusCode})
function execute(host,command){
  return new Promise((resolve,reject)=>{
    const direct=typeof command==='object'&&typeof command?.source==='string'
    const child=spawn('ssh',['-T','-o','BatchMode=yes','-o','ConnectTimeout=8','-o','ServerAliveInterval=20','-o','ServerAliveCountMax=3',host,
      'timeout -k 15s '+seconds+'s '+(direct?'python3 -I -':command)],{stdio:[direct?'pipe':'ignore','pipe','pipe']})
    if(direct){
      child.stdin.on('error',()=>{})
      child.stdin.end(command.source,'utf8')
    }
    const timeout='Hermes exceeded the '+seconds+' second limit. No price was applied.'
    let output='',failure
    function stop(reason){if(!failure){failure=reason;child.kill('SIGKILL')}}
    const timer=setTimeout(()=>stop(timeout),(seconds+30)*1000)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',s=>{
      if(failure)return
      output+=s
      if(output.length>1000000)stop('Hermes output exceeded the limit.')
    })
    child.stderr.resume()
    child.once('error',()=>{clearTimeout(timer);reject(Error('Unable to start the Hermes SSH connection.'))})
    child.once('close',code=>{
      clearTimeout(timer)
      if(failure)return reject(Error(failure))
      if(code===124||code===137)return reject(Error(timeout))
      if(code!==0)return reject(Error(code===255?'SSH connection to Hermes failed.':'Hermes command failed (exit '+code+').'))
      resolve({report:output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').trim()})
    })
  })
}
async function drain(){
  if(active)return
  active=true
  try{
    while(pending.length){
      const {host,command,job,resolve,reject}=pending.shift()
      if(job){job.state='running';job.started=Date.now()}
      try{resolve(await execute(host,command))}catch(e){reject(e)}
    }
  }finally{active=false}
}
function enqueue(host,command,job){
  if(!/^[\w.][\w.-]*@[\w.-]+$/.test(host))throw fail('Invalid Hermes host',400)
  if(pending.length>=8)throw fail('Price queue full. Try again later.',409)
  return new Promise((resolve,reject)=>{pending.push({host,command,job,resolve,reject});drain()})
}
function status(j){
  if(!j)throw fail('Search expired or board restarted. Use Search again.',404)
  return {jobId:j.id,state:j.state,elapsed:Math.floor((Date.now()-(j.started||j.created))/1000),
    position:pending.findIndex(p=>p.job===j)+1,limit:seconds,report:j.report,error:j.error}
}
function action(input,host,research){
  for(const [id,j] of jobs)if(j.finished&&Date.now()-j.finished>3600000)jobs.delete(id)
  if(input.action==='status')return status(jobs.get(input.jobId))
  if(input.action!=='start'||typeof input.product!=='string'||!input.product.trim()||input.product.length>300)throw fail('Invalid pricing request',400)
  const key=JSON.stringify(Object.keys(input).sort().map(k=>[k,input[k]]))
  for(const j of jobs.values())if(j.key===key&&!j.finished)return status(j)
  if(jobs.size>=40){
    const oldest=[...jobs.values()].find(j=>j.finished)
    if(!oldest)throw fail('Price queue full.',409)
    jobs.delete(oldest.id)
  }
  const j={id:randomUUID(),key,created:Date.now(),state:'queued'}
  jobs.set(j.id,j)
  research(input,host,false,j).then(({report})=>{
    j.finished=Date.now();j.state='done';j.report=report
  },err=>{
    j.finished=Date.now();j.state='error';j.error=err.message
  })
  return status(j)
}
async function waitForPrice(component){
  const label=document.getElementById('status')
  const key='specdoc.price:'+location.search
  let id
  try{id=sessionStorage.getItem(key)}catch{}
  const remember=value=>{try{if(value)sessionStorage.setItem(key,value);else sessionStorage.removeItem(key)}catch{}}
  let misses=0
  for(;;){
    let r,j
    try{
      r=await fetch('/api/inventory/price',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify(id?{action:'status',jobId:id}:{...component,action:'start'}),signal:AbortSignal.timeout(15000)})
      if(r.status>=500)throw Error('Board unavailable')
      j=await r.json()
      misses=0
    }catch(e){
      if(!id)throw Error('Could not confirm search start. Use Search again to reconnect.')
      if(++misses>5)throw Error('Connection lost. Use Search again to reconnect to this job.')
      label.textContent='Reconnecting to price search…'
      await new Promise(resolve=>setTimeout(resolve,3000))
      continue
    }
    if(!r.ok||j.state==='error'){remember(null);throw Error(j.error||'Search failed')}
    if(j.state==='done'){remember(null);return j.report}
    if(!j.jobId)throw Error('Invalid pricing response. Reload the page.')
    id=j.jobId;remember(id)
    const clock=s=>Math.floor(s/60)+':'+String(s%60).padStart(2,'0')
    label.textContent=j.state==='queued'?'Waiting for Hermes · queue position '+j.position:
      'Price research running · '+clock(j.elapsed)+' elapsed · '+clock(j.limit)+' limit'
    await new Promise(resolve=>setTimeout(resolve,2000))
  }
}
module.exports={enqueue,action,waitForPrice}
