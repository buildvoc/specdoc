'use strict';
const {spawn}=require('child_process');
const {randomUUID}=require('crypto');
const jobs=new Map();
const inventoryReview=require('./discovery-review');
const { readInventory, stage } = require('./discovery-wait');
function components(raw){
 const out=[];const field=k=>raw.match(new RegExp('^'+k+':\\s*([^\\n]+)','m'))?.[1]?.trim()||'';
 const dmi=k=>raw.match(new RegExp('^'+k+':\\s*\\n([^\\n]+)','m'))?.[1]?.trim()||'';
 const add=(category,product,model,qty,evidence,serials=[])=>{if(product)out.push({category,product,model,qty,evidence,serials})};
 const system=dmi('product_name'),vendor=dmi('sys_vendor'),board=dmi('board_name');
 add('Chassis',system,system,1,'System product: '+vendor+' '+system);
 add('Motherboard',[dmi('board_vendor'),board].filter(Boolean).join(' '),board,1,'DMI board name: '+board,
   [raw.match(/^Base Board Information\s*\r?\n(?:(?!^Handle )[^])*?^[ \t]*Serial Number:[ \t]*([^\r\n]+)/mi)?.[1]?.trim()].filter(Boolean));
 const cpu=field('Model name');add('CPU',cpu,cpu.match(/\b(?:i[3579]-\d+[A-Z]*|Ryzen\s+\S+\s+\S+)/i)?.[0]||cpu,Number(field('Socket\\(s\\)'))||1,cpu);
 const mem=new Map();for(const block of raw.split(/(?=^Handle 0x)/m)){if(!/^\s*Memory Device\s*$/m.test(block))continue;const get=k=>block.match(new RegExp('^\\s*'+k+':\\s*([^\\n]+)','m'))?.[1]?.trim()||'';const size=get('Size');if(!/^\d+\s+(?:GB|MB)$/i.test(size))continue;const model=get('Part Number'),serial=get('Serial Number'),key=[get('Manufacturer'),model,size,get('Type')].join(' ');let x=mem.get(key);if(!x){x={category:'Memory',product:key,model,qty:0,evidence:'DMI memory devices',serials:[]};mem.set(key,x)}x.qty++;if(serial&&!/unknown|not specified/i.test(serial))x.serials.push(serial)}out.push(...mem.values());
 for(const line of raw.split(/\r?\n/)){const m=line.match(/^(?:sd[a-z]+|nvme\d+n\d+|vd[a-z]+|hd[a-z]+)\s+(.+?)\s+(\d+(?:\.\d+)?[KMGTPE])\s*(\S*)\s*$/);if(m)add('Storage',m[1].trim(),m[1].trim(),1,line,m[3]?[m[3]]:[]);const gpu=line.match(/^\S+\s+(?:VGA compatible controller|3D controller|Display controller):\s+(.+)/);if(gpu&&/NVIDIA|AMD|ATI/i.test(gpu[1])&&!/integrated|Radeon Graphics|APU/i.test(gpu[1]))add('GPU',gpu[1],gpu[1],1,line)}
 return out.filter(x=>x.model&&x.product);
}
const batches=a=>Array.from({length:Math.ceil(a.length/4)},(_,i)=>a.slice(i*4,i*4+4));
const quote=s=>"'"+s.replace(/'/g,"'\\''")+"'";
const scanCommand='hostname; cat /etc/os-release; lscpu; lsblk -d -e 7 -o NAME,MODEL,SIZE,SERIAL; lspci; for f in sys_vendor product_name board_vendor board_name; do echo "$f:"; cat /sys/class/dmi/id/$f 2>/dev/null; done; nvidia-smi --query-gpu=name,memory.total --format=csv 2>/dev/null; true';
function valid(ip){return typeof ip==='string'&&/^192\.168\.1\.\d{1,3}$/.test(ip)&&Number(ip.split('.').pop())>0&&Number(ip.split('.').pop())<255}
function run(job,host,command,input='',ms=30000,tunnel=false){return new Promise((resolve,reject)=>{const c=spawn('/usr/bin/ssh',[
'-T',
'-p','22',
'-i','/home/hp/.ssh/id_ed25519_memex_model_control',
'-o','IdentitiesOnly=yes',
'-o','BatchMode=yes',
'-o','StrictHostKeyChecking=yes',
'-o','ConnectTimeout=8',
host,command
],{stdio:['pipe','pipe','pipe']});job.child=c;let out='',err='';const timer=setTimeout(()=>{c.kill();reject(Error('SSH command timed out'))},ms);c.stdout.on('data',b=>{out+=b;if(out.length>200000){c.kill();reject(Error('Output limit exceeded'))}});c.stderr.on('data',b=>{err=(err+b).slice(-2000)});c.stdin.on('error',()=>{});c.on('error',e=>{clearTimeout(timer);reject(e)});c.on('close',code=>{clearTimeout(timer);job.child=null;if(code!==0)reject(Error('Command failed (exit '+code+')'+(err?': '+(input.trim()?err.split(input.trim()).join('[redacted]'):err).trim().slice(-500):'')));else resolve(out)});c.stdin.end(input)})}
function start(input,secure,load,hermes){if(!valid(input.ip))throw Error('Enter an IP in 192.168.1.1–254');if(!/^[a-z_][a-z0-9_-]{0,31}$/.test(input.user||''))throw Error('Invalid SSH username');if(input.password&&(typeof input.password!=='string'||input.password.length>256||/[\r\n]/.test(input.password)))throw Error('Invalid sudo password');if([...jobs.values()].some(j=>j.state==='running'))throw Error('Discovery already running');for(const [id,j] of jobs)if(Date.now()-j.created>1800000)jobs.delete(id);const id=randomUUID(),job={state:'running',stage:'Collecting hardware',created:Date.now()};jobs.set(id,job);let password=input.password||'';delete input.password;(async()=>{try{const host=input.user+'@'+input.ip;const tunnel=input.connection==='tunnel';job.hardware=await run(job,host,scanCommand,'',30000,tunnel);if(job.cancelled)return;try{job.hardware+='\nMemory and board:\n'+await run(job,host,password?'sudo -k -S -p "" /usr/sbin/dmidecode -t memory -t baseboard':'sudo -n /usr/sbin/dmidecode -t memory -t baseboard',password?password+'\n':'',30000,tunnel)}catch(e){job.warning='Privileged discovery unavailable: '+e.message}finally{password=''}if(job.cancelled)return;job.stage='Reading HedgeDoc inventory';const d=await readInventory(job,load);await inventoryReview.scan(job,d,components(job.hardware),hermes,run,quote);if(!job.cancelled)job.state='done'}catch(e){if(!job.cancelled){job.state='error';job.warning=e.message}}finally{password=''}})();return {id}}
function status(id){const j=jobs.get(id);if(!j)throw Error('Unknown discovery');const {child,cancelled,waitUntil,...data}=j;return {...data,stage:stage(j)}}
function cancel(id){const j=[...jobs.values()].find(job=>job.scanId===id&&job.state==='running')||jobs.get(id);if(!j)throw Error('Unknown discovery');j.cancelled=true;j.state='cancelled';j.child?.kill();return {ok:true}}
function missing(input,load,hermes){
  return inventoryReview.missing(input,load,hermes,jobs,run,quote)
}
module.exports={start,status,cancel,valid,missing,components,batches};
