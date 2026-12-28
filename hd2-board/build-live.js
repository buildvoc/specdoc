'use strict'
const fs=require('node:fs'),path=require('node:path')
const stages=[
  [/^Reading source/,'Reading the project'],
  [/^(Fetched |Progress:)/,'Reviewing source files'],
  [/^Identif/,'Finding the main components'],
  [/^(Analyzing|Generated project)/,'Mapping relationships'],
  [/^(Determining|Determined)/,'Planning the chapters'],
  [/^Preparing to write/,'Preparing the specification'],
  [/^Writing chapter (\d+)/,'Writing chapter'],
  [/^(Finished writing|Combining tutorial|Tutorial generation)/,'Assembling the index']
]
function clean(text){
  return String(text||'').replace(/\b(?:https?:\/\/|www\.)\S+|(?:\d{1,3}\.){3}\d{1,3}|\S+@\S+|\/(?:data|home|tmp|var|root|etc)\/\S+|\b(?:GPU-|BUILD-)[\w-]+/gi,'…')
    .replace(/^.*(?:password|api[_ -]?key|access[_ -]?token|bearer |secret|private[_ -]?key).*$/gim,'…')
}
function event(job,msg,line){
  if(!job.record.live)return
  if(job.record.workload==='website-v2'){
    if(typeof msg?.htmlDelta==='string')job.html=(job.html||'')+msg.htmlDelta
    return
  }
  if(line){
    for(const [re,label] of stages){
      const match=line.match(re)
      if(match){
        job.stage=label+(match[1]&&/^\d+$/.test(match[1])?' '+match[1]:'')
        job.text=''
        if(/^Preparing to write/.test(line))job.total=Number(line.match(/\d+/)?.[0])||null
        if(/^Writing chapter/.test(line))job.chapter=Number(match[1])
        break
      }
    }
  }else if(msg){
    if(msg.liveMode)job.mode=msg.liveMode
    if(typeof msg.liveText==='string')job.text=clean(msg.liveText)
  }
}
function state(record,job){
  const r=record,calls=r.calls||[],finished=r.status==='complete'
  const tokens=calls.length&&calls.every(c=>Number.isFinite(c.output))?calls.reduce((a,c)=>a+c.output,0):null
  const seconds=job?(Date.now()-Date.parse(r.started))/1000:r.seconds
  const elapsed=calls.reduce((a,c)=>a+c.seconds,0)
  const project=clean(path.basename(r.directory)).slice(0,48)
  const model=clean(path.basename(r.model)).slice(0,55)
  const coverage=r.sample?'a sample of '+r.files+' files':r.files+' selected files'
  const duration=Math.max(1,Math.round(seconds))
  const clock=duration>=60?Math.floor(duration/60)+' min '+duration%60+' sec':duration+' sec'
  return {project,model,status:r.status,seconds,files:r.files,sample:r.sample,mode:job?.mode,
    calls:calls.length,rate:tokens&&elapsed?tokens/elapsed:null,chapter:job?.chapter,total:job?.total,chapters:r.chapters,
    stage:job?.stage||(finished?'Specification complete':'Starting PocketFlow'),text:job?.text||'',
    caption:finished?'Build A wrote '+r.chapters+' chapters and a linked index for '+project+' in '+clock+'. We used '+model+' locally with PocketFlow to document '+coverage+'. Time includes reading the project and checking the finished files.\n\nHampshire Tech Revival · Giving old tech new life.':''}
}
function serve(req,res,logs,active){
  const q=new URL(req.url,'http://localhost').searchParams
  const view=q.has('showcase')
  if(!view&&!q.has('buildLive'))return false
  const id=q.get(view?'showcase':'buildLive')
  const send=(code,type,data)=>{
    res.writeHead(code,{'content-type':type+'; charset=utf-8','cache-control':'private, no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff',
      'content-security-policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; media-src blob:; img-src data:; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'"})
    res.end(data);return true
  }
  if(/^\d{13}-[\w-]{6}$/.test(id)){
    try {
      const job=active?.record.id===id?active:null
      const r=job?.record||JSON.parse(fs.readFileSync(path.join(logs,id,'result.json'),'utf8'))
      if(r.live&&r.id===id){
        if(!job&&r.status==='running')r.status='interrupted'
        if(r.workload==='website-v2'){
          if(view)return send(200,'text/html',fs.readFileSync(path.join(__dirname,'live-site.html')))
          const ready=r.status==='complete'&&r.websiteBytes>0
          const raw=ready?fs.readFileSync(path.join(logs,id,'website.html'),'utf8'):job?.html||''
          const start=raw.search(/<!doctype\s+html\b|<html\b/i)
          const html=start<0?'':raw.slice(start)
          const call=r.calls[0]
          const seconds=call?.seconds??((Date.now()-Date.parse(r.started))/1000)
          const offset=Number(q.get('offset'))
          const reset=ready||!Number.isInteger(offset)||offset<0||offset>html.length
          return send(200,'application/json',JSON.stringify({status:r.status,model:clean(path.basename(r.model)).slice(0,55),
            seconds,measured:!!call,ready,caption:r.advert||'',reset,html:reset?html:html.slice(offset),
            rate:call?.output&&seconds?call.output/seconds:null}))
        }
        if(view)return send(200,'text/html',fs.readFileSync(path.join(__dirname,'build-live.html')))
        return send(200,'application/json',JSON.stringify(state(r,job)))
      }
    }catch{}
  }
  return send(404,'text/plain','Build A run unavailable')
}
module.exports={event,serve,state}
