'use strict'
const {spawn}=require('child_process')
let busy=false
const remote=String.raw`import os, signal, subprocess, sys, time
from pathlib import Path
prefix=b'Read-only price research. Search the web'
def searches():
    result=[]
    for p in Path('/proc').iterdir():
        if not p.name.isdigit(): continue
        try:
            if p.stat().st_uid != os.getuid(): continue
            a=(p/'cmdline').read_bytes().split(b'\0')
            if any(a[i:i+2]==[b'chat',b'-q'] and a[i+2].startswith(prefix) for i in range(len(a)-2)) and any(b'/hermes' in x for x in a[:2]): result.append(int(p.name))
        except (OSError,ProcessLookupError): pass
    return result
for pid in searches():
    try: os.kill(pid,signal.SIGTERM)
    except ProcessLookupError: pass
for _ in range(20):
    if not searches(): break
    time.sleep(.25)
if searches(): sys.exit('Price search still running; retry stop')
hermes='/home/hp/.local/bin/hermes'
def gateway(*args):
    try:
        result=subprocess.run([hermes,'gateway',*args],timeout=45)
    except subprocess.TimeoutExpired:
        sys.exit('Gateway command timed out; check Hermes status before retrying')
    if result.returncode:
        sys.exit('Gateway command failed: '+args[0]+' (exit '+str(result.returncode)+')')
gateway('stop','--yes')
if sys.argv[1]=='restart':
    gateway('start')
    gateway('status')
print('Hermes '+('restarted' if sys.argv[1]=='restart' else 'stopped'))
`
async function control(action,host){
 if(!['stop','restart'].includes(action))throw Error('Invalid action')
 if(host!=='hp@192.168.1.185')throw Error('Hermes host is not configured for .185')
 if(busy)throw Error('Hermes control already running')
 busy=true
 try{return await new Promise((resolve,reject)=>{
 const child=spawn('ssh',['-T','-o','BatchMode=yes','-o','ConnectTimeout=8',host,'python3 - '+action],{stdio:['pipe','pipe','pipe']});let out='';const timer=setTimeout(()=>child.kill(),110000);child.stdin.on('error',()=>{});child.stdin.end(remote);for(const stream of [child.stdout,child.stderr])stream.on('data',b=>{out=(out+b).slice(-8000)});child.on('error',e=>{clearTimeout(timer);reject(e)});child.on('close',code=>{clearTimeout(timer);if(code!==0)reject(Error(out||'Hermes control failed or timed out'));else resolve({ok:true,message:out.trim()})})
 })}finally{busy=false}
}
module.exports={control}
