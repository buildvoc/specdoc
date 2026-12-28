'use strict'
const ram=require('./system-memory')
const showcase=require('./build-live')
const website=require('./website-preview')
const fs = require('node:fs')
const path = require('node:path')
const {spawn} = require('node:child_process')
const readline = require('node:readline')
const root = path.resolve(__dirname,'..')
const logs = path.join(root,'logs','pocketflow-lab')
const hosts = [...new Set((process.env.SPECDOC_REFRESH_HOSTS || '185,169').split(',').map(x=>x.trim())
  .filter(x=>/^[1-9]\d{0,2}$/.test(x) && Number(x)<255 && x!=='142'))]
const profiles = [...new Set([...hosts.map(h=>'http://192.168.1.'+h+':8080/v1'),
  'http://192.168.1.99:8082/v1','http://192.168.1.99:8080/v1','http://192.168.1.99:11434/v1',...hosts.map(h=>'http://192.168.1.'+h+':11434/v1')])]
let active = null
function check(ok,why) { if (!ok) throw Error(why) }
async function memexDefaults() {
  const r=await fetch('http://192.168.1.142:8180/memex-model-settings',{
    redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000)
  })
  check(r.ok,'Memex settings HTTP '+r.status)
  const m=await r.json()
  const base=String(m.baseUrl).replace(/\/$/,'').replace(/\/v1$/,'')+'/v1'
  check(profiles.includes(base),'Memex server is outside the board’s configured endpoints.')
  check(m.provider===(base.includes(':11434/')?'ollama':'llamacpp'),'Check the provider and port in Memex.')
  check(typeof m.defaultModel==='string' && [m.numCtx,m.maxPromptChars,m.temperature,m.timeoutSeconds].every(Number.isFinite),'Unexpected Memex profile')
  return {base,model:m.defaultModel,context:m.numCtx,chars:m.maxPromptChars,temperature:m.temperature,
    timeout:m.timeoutSeconds,cache:m.llamacppCachePrompt===true,provider:m.provider}
}
async function discover(base) {
  check(profiles.includes(base),'Unknown endpoint')
  const get = async url=>{
    const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(10000)})
    check(r.ok,'Endpoint returned HTTP '+r.status)
    return r.json()
  }
  const list=await get(base+'/models')
  const models=list.data.map(x=>x.id).filter(x=>typeof x==='string' && x.length<512)
  check(models.length,'No models available')
  let context=null
  if (!base.includes(':11434/')) {
    const props=await get(base.slice(0,-3)+'/props').catch(()=>null)
    const n=props?.default_generation_settings?.n_ctx ?? props?.n_ctx
    if (Number.isSafeInteger(n) && n>0) context=n
  }
  return {models,context}
}
function validate(v,info) {
  check(!v.workload||v.workload==='website-v2','Refresh the page to load the Liphook benchmark.')
  const web=v.workload==='website-v2'
  if(web) {
    check(typeof v.publicName==='string' && v.publicName.length<=100 && !/[\x00-\x1f]/.test(v.publicName),'Check public build name')
    v.directory='Cedar Street Bikes'
    v.host=hosts[0]
  }
  check((web||hosts.includes(v.host)) && profiles.includes(v.base),'Select a configured host')
  check(web || typeof v.directory==='string' && /^\/data\/projects\/[A-Za-z0-9_][\w.-]{0,119}$/.test(v.directory),'Select a direct project under /data/projects')
  check(info.models.includes(v.model),'Refresh models and select an available ID')
  for (const [key,min,max] of [['timeout',10,3600],['context',2048,1048576],['chars',1024,4000000]]) {
    check(Number.isInteger(v[key]) && v[key]>=min && v[key]<=max,'Invalid '+key)
  }
  check(!info.context || v.context<=info.context,'Server context is '+info.context+'. Lower the test budget.')
  check(Number.isFinite(v.temperature)&&v.temperature>=0&&v.temperature<=2,'Invalid temperature')
  const {host,base,directory,model,timeout,context,chars,temperature}=v
  return {host:web?new URL(base).hostname.split('.').pop():host,base,directory,model,timeout,context,chars,temperature,serverContext:info.context,
    ...(web?{workload:'website-v2',publicName:v.publicName.trim(),prompt:website.prompt}:{}),
    live:v.live===true,cache:v.cache===true,sample:v.sample!==false,ollama:base.includes(':11434/')}
}
function history() {
  if (!fs.existsSync(logs)) return []
  return fs.readdirSync(logs).filter(x=>/^\d{13}-[\w-]+$/.test(x)).sort().reverse().slice(0,15)
    .flatMap(x=>{try {
      const r=JSON.parse(fs.readFileSync(path.join(logs,x,'result.json'),'utf8'))
      if (r.status==='running' && active?.record.id!==r.id) r.status='interrupted'
      return [r]
    } catch {return []}})
}
function start(cfg) {
  check(!active,'An LLM benchmark is already running')
  fs.mkdirSync(logs,{recursive:true,mode:0o700})
  const web=cfg.workload==='website-v2'
  const dir=fs.mkdtempSync(path.join(logs,Date.now()+'-'))
  const record={...cfg,id:path.basename(dir),started:new Date().toISOString(),status:'running',lines:[],calls:[]}
  const save=()=>{
    fs.writeFileSync(path.join(dir,'next.json'),JSON.stringify(record),{mode:0o600})
    fs.renameSync(path.join(dir,'next.json'),path.join(dir,'result.json'))
  }
  const line=s=>{
    record.lines.push(s.slice(0,300))
    record.lines=record.lines.slice(-80)
  }
  save()
  const child=spawn(path.join(root,'pocketflow/.venv/bin/python'),['-u',path.join(__dirname,web?'website-test.py':'pocketflow-lab.py')],
    {cwd:dir,detached:true,stdio:['pipe','pipe','ignore'],env:{PATH:process.env.PATH,HOME:process.env.HOME,LANG:'C.UTF-8'}})
  const job=active={record,child}
  child.stdin.on('error',()=>{})
  child.stdin.end(JSON.stringify(cfg))
  readline.createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',s=>{
    showcase.event(job,null,s)
    if (s.startsWith('@pf ')) {
      let msg
      try {msg=JSON.parse(s.slice(4))} catch {return}
      showcase.event(job,msg)
      if(msg.stage)line(msg.stage)
      if(msg.generation)record.generation=msg.generation
      if(msg.websiteBytes)record.websiteBytes=msg.websiteBytes
      if(msg.error) {record.error=msg.error; line(msg.error)}
      if(msg.memorySample || msg.telemetry) {
        const sample=msg.telemetry||msg.memorySample
        record.systemMemory=ram.memory(sample)
        record.ramLabel=ram.summary(sample)
      }
      if(msg.telemetry) {
        record.telemetry=msg.telemetry
        const devices=Object.values(msg.telemetry.peaks).map(g=>g.name)
        const stats=msg.telemetry.system
        if(stats?.cpu)line('CPU mean '+stats.cpu.mean.toFixed(1)+'% · peak '+stats.cpu.high.toFixed(1)+'%')
        if(stats?.available)line('Minimum available RAM '+(stats.available.low/1024).toFixed(1)+' GiB · swap peak '+(stats.swap?.high?.toFixed(0)??'—')+' MiB')
        if(msg.telemetry.samples)line('Build diagnostics · '+msg.telemetry.samples+' samples · expand under Compare GPUs')
        line(devices.length?'GPU · '+devices.join(' + '):'GPU sampling unavailable on inference host')
      }
      if(msg.outputDir) {record.outputDir=msg.outputDir;record.chapters=msg.chapters;line('Verified index + '+msg.chapters+' chapters · '+msg.outputDir)}
      if(msg.revision) {record.revision=msg.revision;record.files=msg.files;line(msg.files+' files · '+msg.revision.slice(0,10))}
      if(msg.call) {
        const c=msg.call
        record.calls.push(c)
        if(web) line('Generation '+c.seconds+' s · first visible text '+(c.firstText??'—')+' s')
        line('Prompt '+(c.prompt??'—')+' · output '+(c.output??'—')+' · '+c.seconds+' s · '+(Number.isFinite(c.decode)?c.decode.toFixed(1)+' decode tok/s':c.finish||'reply'))
      }
    } else if (/^(Reading source|Progress:|Fetched |Identif|Analyzing relationships|Generated project summary|Determining chapter|Determined chapter|Preparing to write|Writing chapter|Finished writing|Combining tutorial|Tutorial generation|Prompt \d+)/.test(s)) line(s)
  })
  child.on('error',()=>line('Unable to start pocketflow/.venv/bin/python'))
  child.on('close',code=>{
    clearTimeout(job.timer)
    record.status=job.stopped?'stopped':code===0&&(web?record.websiteBytes&&record.calls.length===1:record.outputDir)?'complete':'failed'
    record.seconds=(Date.now()-Date.parse(record.started))/1000
    if(web&&record.status==='complete')record.advert=website.advert(record)
    line('Test '+record.status)
    active=null
    try {save()} catch {console.error('Could not save PocketFlow test',record.id)}
  })
}
exports.handle=async function(req,res,read) {
  function reply(code,obj) {
    res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'})
    res.end(JSON.stringify(obj))
  }
  try {
    if(req.method==='GET'&&new URL(req.url,'http://localhost').searchParams.has('overview')){
      return reply(200,{html:await require('./builder-summary').render(path.dirname(logs),await require('./project-compare').load(logs))})
    }
    if(req.method==='GET'&&showcase.serve(req,res,logs,active))return
    if(req.method==='GET'&&website.serve(req,res,logs))return
    if(req.method==='GET') return reply(200,{hosts,profiles,active:active?.record||null,history:history().filter(x=>x.id!==active?.record.id).map(r=>({...r,ramLabel:r.ramLabel||ram.summary(r.telemetry)}))})
    if(req.method!=='POST'||!['http://'+req.headers.host,'https://'+req.headers.host].includes(req.headers.origin)||
        req.headers['content-type']!=='application/json')return reply(403,{error:'Forbidden'})
    const v=JSON.parse(await read(req,4096))
    if(v.action==='memex')return reply(200,await memexDefaults())
    if(v.action==='models')return reply(200,await discover(v.base))
    if(v.action==='start') {
      const cfg=validate(v,await discover(v.base))
      cfg.build=await require('./project-compare').identify(cfg.base)
      start(cfg)
      return reply(200,{ok:true,id:active.record.id})
    }
    else if(v.action==='stop') {
      check(active && active.record.id===v.id,'This test is no longer running')
      const job=active
      job.stopped=true
      if(job.child.pid) {
        process.kill(-job.child.pid,'SIGTERM')
        job.timer=setTimeout(()=>{if(active===job)try{process.kill(-job.child.pid,'SIGKILL')}catch{}},4000)
      }
    } else throw Error('Unknown action')
    reply(200,{ok:true})
  } catch(err) {reply(400,{error:err.message})}
}
exports.render=html=>{
  const panel=fs.readFileSync(path.join(__dirname,'pocketflow-lab.html'),'utf8').replace('CEDAR_PROMPT',website.prompt)
  html=html.replace('Compare sustained llama.cpp inference on two builds.','Compare local AI speed and review real work.')
    .replace(/<section id="refresh-results"[^]*?<\/section>/,m=>'<details class="bs-fold"><summary>Project results and run history</summary>'+m+'</details>')
    .replace(/<section><h2>Compare GPUs<\/h2>[^]*?<\/section>/,m=>'<details class="bs-fold"><summary>Compare GPUs and inspect build diagnostics</summary>'+m+'</details>')
  const anchor = html.includes('<details class="bs-fold"><summary>Project') ? '<details class="bs-fold"><summary>Project' : '<section><h2>Stress test</h2>'
  return html.replace(anchor,()=>panel+anchor).replace('loadHistory(data.builds)',()=>`loadHistory(data.builds)
  window.updateBuildOverview?.()
  const snapshot=data.builds.find(row=>row.cachedAt)
  const warning=document.getElementById('pf-cache-warning')
  if (warning) warning.textContent=snapshot?'HedgeDoc timed out. Read-only history from '+snapshot.cachedAt+'. Reload before saving.':''`)
}
