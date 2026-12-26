'use strict';
const {spawn}=require('child_process');
const {randomUUID}=require('crypto');
const jobs=new Map();
const inventoryReview=require('./discovery-review');
const { readInventory, stage } = require('./discovery-wait');
const scanStocks=new WeakMap()
const reports=new WeakMap()
function serialValue(v){
 const s=String(v??'').trim()
 return /^[a-z0-9][a-z0-9._-]{2,95}$/i.test(s)&&!/^(0+|f{8,}|none|unknown|default|notavailable|1234567890?|0{8}-0{4}-0{4}-0{4}-0{12}|f{8}-f{4}-f{4}-f{4}-f{12})$/i.test(s)?s:''
}
function probeReport(raw,ip,tree,dmi,gpu,smart,notes){
 const rows=[],keys={},parts=components(raw)
 const safe=v=>String(v??'').replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,180)
 const row=(label,...values)=>rows.push([label,values.map(safe).filter(Boolean).join(' · ')||'Unknown'])
 const val=(s,k)=>s.split(/\r?\n/).find(l=>l.includes(':')&&l.split(':')[0].trim()===k)?.split(':').slice(1).join(':').trim()||''
 const block=(k)=>dmi.split(/^Handle /m).find(b=>b.split(/\r?\n/).some(l=>l.trim()===k))||''
 const dm=(k,f)=>val(block(k),f)
 const nodes=[]
 function visit(n){if(!n||typeof n!=='object')return;nodes.push(n);if(Array.isArray(n.children))n.children.forEach(visit)}
 if(Array.isArray(tree))tree.forEach(visit);else visit(tree)
 const sys=nodes.find(n=>n.class==='system')||{},cfg=sys.configuration||{}
 const byId=id=>nodes.find(n=>n.id===id)||{}
 const board=byId('core'),bios=byId('firmware')
 const id=(k,v)=>{const s=serialValue(v);if(s)keys[k]=s;return s}
 const sn=id('system_serial',serialValue(sys.serial)||dm('System Information','Serial Number'))
 const chassis=id('chassis_serial',dm('Chassis Information','Serial Number'))
 const uuid=id('system_uuid',cfg.uuid||dm('System Information','UUID'))
 const mb=id('motherboard_serial',serialValue(board.serial)||dm('Base Board Information','Serial Number')||parts.find(p=>p.category==='Motherboard')?.serials[0])
 const model=dm('System Information','Product Name')||parts.find(p=>p.category==='Chassis')?.model||sys.product
 const sku=cfg.sku||dm('System Information','SKU Number')
 const unit=parts.find(p=>p.category==='Chassis')
 if(unit&&chassis)unit.serials=[chassis]
 row('Scan',new Date().toISOString(),ip,raw.split('\n')[0])
 row('Operating system',raw.match(/^PRETTY_NAME="?([^"\n]+)/m)?.[1])
 row('System',model,sku&&'SKU '+sku,sn&&'Serial '+sn)
 row('UUID',uuid)
 row('Chassis',dm('Chassis Information','Type')||cfg.chassis,chassis&&'Serial '+chassis)
 row('Motherboard',board.vendor,board.product||dm('Base Board Information','Product Name'),mb)
 row('BIOS',bios.vendor||dm('BIOS Information','Vendor'),bios.version||dm('BIOS Information','Version'),bios.date||dm('BIOS Information','Release Date'))
 const socket=dm('Processor Information','Socket Designation')
 const cpus=nodes.filter(n=>n.class==='processor')
 for(const n of cpus)row('CPU',n.product,n.slot||(cpus.length===1?socket:''),n.configuration?.cores&&n.configuration.cores+' cores',n.configuration?.threads&&n.configuration.threads+' threads')
 if(!cpus.length)row('CPU',val(raw,'Model name'),socket,val(raw,'Core(s) per socket')+' cores/socket',val(raw,'CPU(s)')+' threads')
 const gb=n=>n?Number((n/1073741824).toFixed(2))+' GiB':''
 const banks=nodes.filter(n=>/^bank(:|$)/.test(n.id)&&n.size)
 row('Memory',gb(byId('memory').size),dm('Physical Memory Array','Maximum Capacity')&&'Maximum '+dm('Physical Memory Array','Maximum Capacity'),dm('Physical Memory Array','Number Of Devices')&&dm('Physical Memory Array','Number Of Devices')+' slots')
 // Keep negotiated signalling rates distinct from benchmark throughput.
 const memoryDevices=dmi.split(/^Handle /m).filter(b=>/\nMemory Device\r?\n/.test(b)&&/^\d/.test(val(b,'Size')))
 function dimmRate(b){
   const configured=val(b,'Configured Memory Speed')||val(b,'Configured Clock Speed')
   const rated=val(b,'Speed')
   const valid=s=>/^\d+(?:\.\d+)?\s*(?:MT\/s|MHz|GT\/s)$/i.test(s)
   return valid(configured)?'Configured '+configured:valid(rated)?'Rated '+rated+' · configured unknown':'Configured rate unknown'
 }
 for(const n of banks){
   const b=memoryDevices.find(b=>n.serial&&serialValue(n.serial)&&val(b,'Serial Number')===n.serial)||
     memoryDevices.find(b=>n.slot&&val(b,'Locator')===n.slot)||''
   const rate=dimmRate(b)
   const desc=rate.startsWith('Configured ')&&rate.endsWith('MT/s')?String(n.description||'').replace(/\s+\d+ MHz.*$/,''):n.description
   row('DIMM',n.slot,n.vendor,n.product,gb(n.size),desc,rate,n.serial)
 }
 if(!banks.length)for(const b of memoryDevices)row('DIMM',...['Locator','Manufacturer','Part Number','Size','Type'].map(k=>val(b,k)),dimmRate(b),val(b,'Serial Number'))
 for(const n of nodes){
  const c=n.configuration||{}
  if(n.class==='display')row('Graphics',n.product,c.driver,n.businfo)
  if(n.class==='network')row('Network',n.vendor,n.product,n.logicalname,n.serial,c.ip,c.driver,c.link&&'Link '+c.link,c.duplex,n.size&&n.size/1e6+' Mb/s',n.capacity&&'Max '+n.capacity/1e6+' Mb/s')
  if(n.class==='storage'&&/^nvme/.test(n.id)||n.class==='disk'&&n.size)row('Storage',n.logicalname,n.product,n.serial,n.version,n.size&&n.size+' bytes')
 }
 // Fall back to the target's kernel data for missing or partial lshw output.
 const extra=raw.split('\n-- SpecDoc devices --\n')[1]||''
 const controllers=new Set([...raw.matchAll(/^(nvme\d+)n\d+\s/gm)].map(m=>m[1]))
 const sata=new Set()
 const pcie=(rate,width)=>{
   const speed=String(rate).match(/^(\d+(?:\.\d+)?)\s*GT\/s/i)
   return speed?speed[1]+' GT/s per lane · '+(/^[1-9]\d*$/.test(width)?'×'+width:'width unknown'):'Unknown'
 }
 for(const line of extra.split(/\r?\n/)){
   const [type,dev,a,b,c,e]=line.split('|')
   if(type==='PCIE'&&/^nvme\d+$/.test(dev)){
     controllers.delete(dev)
     row('NVMe PCIe link','/dev/'+dev,'Current '+pcie(a,b),'Device maximum '+pcie(c,e))
   }
   if(type==='SATA'&&/^sd[a-z]+$/.test(dev)&&/^link\d+$/.test(a)){
     sata.add(dev)
     row('SATA link','/dev/'+dev,a,/^\d+(?:\.\d+)? Gbps$/i.test(b)?'Current '+b:'Current unknown')
   }
 }
 for(const name of controllers)row('NVMe PCIe link','/dev/'+name,'Unknown')
 for(const [dev,s] of smart){
   const v=s.interface_speed
   if(!sata.has(dev.split('/').pop())&&(s.sata_version||s.device?.protocol==='ATA')&&v)
     row('SATA link',dev,'Current '+(v.current?.string||'unknown'),'Maximum '+(v.max?.string||'unknown'))
 }
 const pci=raw.split(/\r?\n/).filter(l=>/^\S+\s+(?:VGA compatible controller|3D controller|Display controller):/.test(l))
 for(const line of pci){
   const bus=line.split(/\s/)[0]
   if(!nodes.some(n=>n.class==='display'&&n.businfo?.endsWith(bus)))row('Graphics',line)
 }
 if(!nodes.some(n=>n.class==='disk'&&n.size))for(const p of parts.filter(p=>p.category==='Storage'))row('Storage',p.evidence)
 let network=false
 for(const line of extra.split(/\r?\n/)){
   const [type,name,mac,addr,speed,driver]=line.split('|')
   if(type==='NIC'&&name){
     network=true
     const nic=nodes.find(n=>n.class==='network'&&n.logicalname===name)
     if(!nic?.serial||!nic?.configuration?.ip||!nic?.configuration?.driver||!nic?.size)
       row('Network interface',name,mac,addr,driver,/^[1-9]\d*$/.test(speed)?speed+' Mb/s':'Speed unknown')
   }
   if(type==='NVME'&&name&&mac&&!nodes.some(n=>n.logicalname==='/dev/'+name&&n.version))row('NVMe firmware',name,mac)
 }
 if(!network&&!nodes.some(n=>n.class==='network'))notes.push('Network details unavailable. Check lshw or ip on the target.')
 if(!cpus.some(n=>n.slot)&&!socket)notes.push('CPU socket designation unavailable')
 row('Power supply',dm('System Power Supply','Model Part Number')||byId('power').product,dm('System Power Supply','Status'),dm('System Power Supply','Max Power Capacity')&&'Capacity '+dm('System Power Supply','Max Power Capacity'),dm('System Power Supply','Serial Number'))
 const cards=gpu.split(/^GPU (?=[0-9a-f]+:)/im).slice(1)
 if(!cards.length&&/NVIDIA/i.test(raw))notes.push('GPU serial and health unavailable. Check nvidia-smi on the target.')
 const after=(s,key)=>s.split(key)[1]||''
 for(const card of cards){
  const bus=card.split(/\r?\n/)[0].trim().split(':').slice(-2).join(':')
  const serial=serialValue(val(card,'Serial Number'))
  if(!serial)notes.push('GPU serial unavailable for '+bus)
  const part=parts.find(p=>p.category==='GPU'&&p.evidence.split(/\s/)[0].endsWith(bus))
  if(part&&serial)part.serials=[serial]
  row('NVIDIA',val(card,'Product Name'),val(card,'Product Architecture'),serial,val(card,'GPU UUID'),val(after(card,'FB Memory Usage'),'Total'))
  row('GPU firmware',val(card,'VBIOS Version'),val(card,'Board Part Number'),val(card,'GPU Part Number'),'Driver '+val(gpu,'Driver Version'),'CUDA '+val(gpu,'CUDA Version'))
  row('GPU link',bus,'PCIe Gen '+val(after(card,'PCIe Generation'),'Current'),val(after(card,'Link Width'),'Current'))
  const ecc=after(card,'Aggregate'),retired=after(card,'Retired Pages')
  row('GPU health',val(card,'GPU Current Temp'),'Power limit '+val(card,'Current Power Limit'),'ECC '+val(after(card,'ECC Mode'),'Current'),'Aggregate single/double '+val(ecc,'Total')+'/'+val(after(ecc,'Double Bit'),'Total'),'Retired pages single/double '+val(retired,'Single Bit ECC')+'/'+val(retired,'Double Bit ECC'))
 }
 for(const [dev,s] of smart){
  const h=s.nvme_smart_health_information_log||{}
  row('SMART',dev,s.model_name,s.serial_number,s.firmware_version&&'Firmware '+s.firmware_version,s.user_capacity?.bytes&&s.user_capacity.bytes+' bytes',s.smart_status?.passed===true?'Passed':s.smart_status?.passed===false?'FAILED':'Health unknown')
  const fields={'Temperature °C':s.temperature?.current??h.temperature,'Power-on hours':s.power_on_time?.hours??h.power_on_hours,'Power cycles':s.power_cycle_count??h.power_cycles,'Used %':h.percentage_used,'Spare %':h.available_spare,'Critical warning':h.critical_warning,'Unsafe shutdowns':h.unsafe_shutdowns,'Media errors':h.media_errors,'Error log entries':h.num_err_log_entries,'Data units read':h.data_units_read,'Data units written':h.data_units_written}
  for(const [k,v] of Object.entries(fields))if(typeof v==='number')row(dev+' '+k,v)
 }
 for(const note of notes)row('Unavailable',note)
 return {parts,report:{keys,rows}}
}
const MULTI_BENCH="import os, sys, tempfile, json, mmap, subprocess, time, stat, signal, re\nunit=1024*1024\nblocks=256\ndef stop(reason):\n    raise ValueError(reason)\ndef identify(root):\n    info=os.stat(root)\n    path='/sys/dev/block/%s:%s'%(os.major(info.st_dev),os.minor(info.st_dev))\n    if not os.path.isdir(path):\n        stop('Not a local device')\n    source='/dev/'+os.path.basename(os.path.realpath(path))\n    devices=subprocess.check_output(['lsblk','-snr','-o','NAME,TYPE',source],text=True,timeout=3)\n    disks={s.split()[0] for s in devices.splitlines() if s.endswith(' disk')}\n    if len(disks)!=1:\n        stop('Multiple or unknown backing drives')\n    disk=disks.pop()\n    ctrl=re.fullmatch(r'(nvme[0-9]+)n[0-9]+',disk)\n    serial=''\n    if ctrl:\n        with open('/sys/class/nvme/'+ctrl.group(1)+'/serial') as f:\n            serial=f.read().strip()\n        if not serial:\n            stop('Missing controller serial')\n    elif re.fullmatch('sd[a-z]+',disk):\n        row=json.loads(subprocess.check_output(['lsblk','-Jd','-o','TRAN,SERIAL','/dev/'+disk],text=True,timeout=3))['blockdevices'][0]\n        if row.get('tran') in ('sata','ata'):\n            serial=(row.get('serial') or '').strip()\n    return disk,serial,info\nimport ctypes as c\ndef cuda_transfer(fd,size,index,source):\n    if size<=0:\n        stop('Empty weights file')\n    try:\n        cuda=c.CDLL('libcuda.so.1')\n    except OSError:\n        stop('NVIDIA driver not found on target')\n    def call(name,*args):\n        rc=getattr(cuda,name)(*args)\n        if rc:\n            stop('CUDA '+name+' failed ('+str(rc)+'). Check GPU index, driver and free VRAM.')\n    call('cuInit',0)\n    import hashlib\n    indexes=str(index).split(',')\n    if len(indexes) not in (1,2) or len(set(indexes))!=len(indexes) or any(not re.fullmatch(r'0|[1-9][0-9]?',i) for i in indexes):\n        stop('Use GPU 0 or a pair such as 0,1')\n    chunk=8*unit\n    cut=((size+2*chunk-1)//(2*chunk))*chunk\n    if len(indexes)==2 and cut>=size:\n        stop('File too small for split transfer')\n    parts=[]\n    try:\n        for i,ordinal in enumerate(indexes):\n            dev=c.c_int()\n            call('cuDeviceGet',c.byref(dev),int(ordinal))\n            name=c.create_string_buffer(128)\n            uuid=c.create_string_buffer(16)\n            call('cuDeviceGetName',name,len(name),dev)\n            call('cuDeviceGetUuid',uuid,dev)\n            ctx=c.c_void_p()\n            ptr=c.c_uint64()\n            first=0 if not i else cut\n            last=size if len(indexes)==1 or i else cut\n            call('cuDevicePrimaryCtxRetain',c.byref(ctx),dev)\n            parts.append((ctx,dev,ptr,first,last,uuid.raw.hex(),name.value.decode('ascii','replace')))\n            call('cuCtxSetCurrent',ctx)\n            free,total=c.c_size_t(),c.c_size_t()\n            call('cuMemGetInfo_v2',c.byref(free),c.byref(total))\n            if last-first+max(1024*unit,total.value//8)>free.value:\n                stop('Insufficient free VRAM on GPU '+ordinal+' with safety margin.')\n            call('cuMemAlloc_v2',c.byref(ptr),c.c_size_t(last-first))\n            call('cuCtxSynchronize')\n        with mmap.mmap(-1,chunk) as buf:\n            buf[:]=bytes(chunk)\n            addr=c.c_void_p(c.addressof(c.c_char.from_buffer(buf)))\n            start=time.perf_counter_ns()\n            for ctx,dev,ptr,first,last,uid,label in parts:\n                call('cuCtxSetCurrent',ctx)\n                for offset in range(first,last,chunk):\n                    n=os.preadv(fd,[buf],offset)\n                    if n!=min(chunk,last-offset):\n                        stop('Weights file changed or short read')\n                    call('cuMemcpyHtoD_v2',c.c_uint64(ptr.value+offset-first),addr,c.c_size_t(n))\n                call('cuCtxSynchronize')\n            elapsed=(time.perf_counter_ns()-start)/1e9\n        names=' + '.join(re.sub('[^a-zA-Z0-9 ._()+-]',' ',p[6]).strip()[:55] for p in parts)\n        key=parts[0][5] if len(parts)==1 else hashlib.sha256(':'.join(p[5] for p in parts).encode()).hexdigest()[:32]\n        return dict(gpuName=names,gpuKey=key,gpuBytes=size,gpuSecs=max(0.000001,round(elapsed,6)),gpuSource=source)\n    finally:\n        for ctx,dev,ptr,*_ in reversed(parts):\n            cuda.cuCtxSetCurrent(ctx)\n            if ptr.value:\n                cuda.cuMemFree_v2(ptr)\n            cuda.cuCtxSetCurrent(None)\n            release=getattr(cuda,'cuDevicePrimaryCtxRelease_v2',None) or cuda.cuDevicePrimaryCtxRelease\n            release(dev)\ndef weight_file(path,index):\n    import hashlib\n    if not os.path.isabs(path) or not path.lower().endswith(('.gguf','.safetensors')) or not stat.S_ISREG(os.lstat(path).st_mode):\n        stop('Choose an absolute path to a regular GGUF or safetensors file')\n    disk,sn,info=identify(path)\n    if not sn:\n        stop('Weights must be on a single SATA or NVMe drive')\n    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_DIRECT)\n    try:\n        st=os.fstat(fd)\n        if not stat.S_ISREG(st.st_mode) or not os.path.samestat(st,info):\n            stop('File changed. Try again.')\n        with mmap.mmap(-1,4096) as buf:\n            n=os.preadv(fd,[buf],0)\n            if n<16 or (buf[:4]!=b'GGUF' if path.lower().endswith('.gguf') else (buf[8:9]!=b'{' or not 2<=int.from_bytes(buf[:8],'little')<st.st_size-8)):\n                stop('Unrecognised weight file header')\n        label=re.sub('[^a-zA-Z0-9 ._()+-]',' ',os.path.basename(path))[:120]\n        out=cuda_transfer(fd,st.st_size,index,label)\n        digest=hashlib.sha256()\n        with mmap.mmap(-1,8*unit) as buf:\n            for offset in range(0,st.st_size,len(buf)):\n                n=os.preadv(fd,[buf],offset)\n                if n!=min(len(buf),st.st_size-offset):\n                    stop('File changed during verification')\n                digest.update(memoryview(buf)[:n])\n        if os.fstat(fd).st_mtime_ns!=st.st_mtime_ns:\n            stop('File changed during transfer')\n        return dict(out,device=disk,serial=sn,gpuSample=digest.hexdigest())\n    finally:\n        os.close(fd)\n\ndef measure(root,disk,serial):\n    actual,sn,info=identify(root)\n    if (actual,sn)!=(disk,serial):\n        stop('Backing device changed')\n    free=os.statvfs(root)\n    if free.f_bavail*free.f_frsize<2*1024*unit:\n        stop('Less than 2 GiB available')\n    import fcntl\n    with tempfile.TemporaryFile(dir=root,buffering=0) as f, mmap.mmap(-1,unit) as buf:\n        fd=f.fileno()\n        if not stat.S_ISREG(os.fstat(fd).st_mode) or os.fstat(fd).st_dev!=info.st_dev:\n            stop('Temporary file check failed')\n        fcntl.fcntl(fd,fcntl.F_SETFL,fcntl.fcntl(fd,fcntl.F_GETFL)|os.O_DIRECT)\n        buf[:]=os.urandom(unit)\n        start=time.monotonic()\n        for i in range(blocks):\n            if os.pwritev(fd,[buf],i*unit)!=unit:\n                stop('Short write')\n        os.fdatasync(fd)\n        split=time.monotonic()\n        for i in range(blocks):\n            if os.preadv(fd,[buf],i*unit)!=unit:\n                stop('Short read')\n        end=time.monotonic()\n        iops=None\n        if disk.startswith('nvme'):\n            import random\n            offsets=random.Random(42).sample(range(blocks*unit//4096),4096)\n            with mmap.mmap(-1,4096) as small:\n                then=time.monotonic()\n                for j,offset in enumerate(offsets):\n                    if os.preadv(fd,[small],offset*4096)!=4096:\n                        break\n                    if j%64==63 and time.monotonic()-then>2:\n                        break\n                else:\n                    iops=round(len(offsets)/(time.monotonic()-then))\n\n        gpu={}\n        if sys.argv[1]=='sample' and serial:\n            try:\n                gpu=cuda_transfer(fd,blocks*unit,sys.argv[2],'Synthetic 256 MiB')\n                gpu['gpuSample']='synthetic256'\n            except (ValueError,OSError,AttributeError) as e:\n                gpu={'gpuError':str(e)[:120]}\n    size=blocks*unit/1000000\n    return dict(**gpu,device=disk,serial=serial,mount=root,iops=iops,read=round(size/(end-split),1),write=round(size/(split-start),1))\ndef candidates(lines,live):\n    seen=set()\n    for line in lines:\n        fields=line.split()\n        if len(fields)<10 or fields[3]!='/' or 'rw' not in fields[5].split(','):\n            continue\n        fstype=line.split(' - ',1)[-1].split()[0]\n        if fstype not in ('ext4','ext3','xfs','f2fs'):\n            continue\n        mount=re.sub(r'\\\\([0-7]{3})',lambda m:chr(int(m[1],8)),fields[4])\n        if mount.startswith(('/boot','/snap/','/proc/','/sys/','/dev/','/run/')) or any(c in mount for c in '|\\n\\r'):\n            continue\n        for root in (['/var/tmp'] if mount=='/' else [os.path.join(mount,'.specdoc-benchmark'),mount]):\n            if root in seen or not os.path.isdir(root) or os.path.islink(root):\n                continue\n            seen.add(root)\n            try:\n                disk,serial,info=identify(root)\n                if fields[2]!='%d:%d'%(os.major(info.st_dev),os.minor(info.st_dev)):\n                    continue\n                if disk.startswith('sd') and root!='/var/tmp':\n                    continue\n                if not serial and (live or root!='/var/tmp'):\n                    continue\n                yield root,disk,serial\n            except (OSError,ValueError,subprocess.SubprocessError):\n                continue\ndef run(lines,live):\n    results={}\n    def alarm(*_):\n        raise TimeoutError()\n    signal.signal(signal.SIGALRM,alarm)\n    deadline=time.monotonic()+65\n    for root,disk,serial in candidates(lines,live):\n        key=serial or disk\n        if key in results and 'error' not in results[key]:\n            continue\n        if len(results)>=12 and key not in results:\n            break\n        item=dict(device=disk,serial=serial,mount=root)\n        results[key]=item\n        try:\n            if not os.access(root,os.W_OK|os.X_OK):\n                stop('No write permission on '+root)\n            remaining=int(deadline-time.monotonic())\n            if remaining<1:\n                raise TimeoutError()\n            signal.alarm(min(22,remaining))\n            results[key]=measure(root,disk,serial)\n        except TimeoutError:\n            item['error']='Drive test timed out'\n        except ValueError as e:\n            item['error']=str(e)\n        except (OSError,subprocess.SubprocessError):\n            item['error']='Cannot use temporary direct I/O at '+root\n        finally:\n            signal.alarm(0)\n    return list(results.values())\nif __name__=='__main__':\n    if sys.argv[1]=='weights':\n        try:\n            print(json.dumps(weight_file(json.loads(sys.stdin.readline()),sys.argv[2])))\n        except ValueError as e:\n            print(json.dumps(dict(error=str(e)[:150])))\n        except (OSError,AttributeError,subprocess.SubprocessError):\n            print(json.dumps(dict(error='Check weight file path, permissions, direct I/O and NVIDIA driver')))\n    else:\n        with open('/proc/self/mountinfo') as mounts:\n            print(json.dumps(run(mounts,sys.argv[1]!='build')))\n"
async function storageTest(probe,raw,report){
 const content=await probe('Sequential storage test','python3 -I -c '+quote(MULTI_BENCH)+' build')
 let list
 try{list=JSON.parse(content)}catch{}
 if(!Array.isArray(list))list=[list]
 if(!list.length)list=[{error:'No supported mounted drive'}]
 for(const data of list){
  const ok=data&&/^(?:nvme\d+n\d+|sd[a-z]+|vd[a-z]+|mmcblk\d+)$/.test(data.device)&&
    raw.split(/\r?\n/).some(line=>line.split(/\s+/)[0]===data.device)&&
    [data.read,data.write].every(v=>Number.isFinite(v)&&v>0)
  if(!ok){
   report.rows.push(['Unavailable','Storage test · '+(String(data?.error||'check Python 3, lsblk and direct I/O').slice(0,120))])
   continue
  }
  const smart=report.rows.find(([k,v])=>k==='SMART'&&v.split(' · ')[0]==='/dev/'+data.device.replace(/n\d+$/,''))
  if(smart&&data.serial&&smart[1].split(' · ')[2]!==data.serial){
   report.rows.push(['Unavailable','Serial mismatch · '+data.device]);continue
  }
  report.rows.push(['Sequential storage test','/dev/'+data.device+' · '+(data.mount||'/var/tmp')+' · 256 MiB · 1 MiB direct I/O · read '+data.read+' MB/s · write '+data.write+' MB/s (includes sync)'])
  if(/^nvme/.test(data.device)&&Number.isSafeInteger(data.iops)&&data.iops>0)report.rows.push(['Random read test','/dev/'+data.device+' · 4 KiB QD1 · '+data.iops+' IOPS'])
 }
}
async function collect(job,host,ip,password,tunnel,exec=run){
 const notes=[],smart=[]
 let denied=false
 async function probe(label,command,root=false){
   if(job.cancelled)throw Error('Cancelled')
   if(root&&denied)return ''
   job.stage='Reading '+label
   const prefix=root?(password?'sudo -k -S -p "" ':'sudo -n '):''
   try{return await exec(job,host,prefix+command,root&&password?password+'\n':'',label==='Sequential storage test'?85000:30000,tunnel)}
   catch(e){
     if(root&&password&&/incorrect password|authentication failure|sorry, try again/i.test(e.message)){
       denied=true
       notes.push('Sudo authentication failed. Remaining privileged checks skipped.')
     }else notes.push(label+' unavailable or permission denied')
     return ''
   }
 }
 let tree
 let dmi=await probe('DMI','/usr/sbin/dmidecode -t memory -t baseboard -t system -t chassis -t bios -t 39 -t processor',true)
 if(!dmi&&!denied)dmi=await probe('Standard DMI','/usr/sbin/dmidecode -t memory -t baseboard -t system -t chassis -t bios -t 39',true)
 if(!dmi)dmi=await probe('Memory and board','/usr/sbin/dmidecode -t memory -t baseboard',true)
 job.hardware+='\n'+dmi
 let json=await probe('lshw','/usr/bin/lshw -json',true)
 if(!json)json=await probe('Unprivileged lshw','/usr/bin/lshw -json')
 if(json)try{tree=JSON.parse(json)}catch{notes.push('Invalid lshw JSON')}
 const gpu=/NVIDIA/i.test(job.hardware)?await probe('NVIDIA','nvidia-smi -q'):''
 const devices=[...new Set([...job.hardware.matchAll(/^(nvme\d+)n\d+\s|^(sd[a-z]+)\s/gm)].map(m=>m[1]||m[2]))]
 for(const name of devices.slice(0,12)){
   const dev='/dev/'+name
   const text=await probe('SMART '+dev,'/usr/sbin/smartctl -a -j '+dev+' || true',true)
   try{
     const s=JSON.parse(text)
     if(!s.smart_status&&!s.nvme_smart_health_information_log)throw Error()
     smart.push([dev,s])
   }catch{notes.push('No SMART readings for '+dev+' (check smartmontools and sudo)')}
 }
 if(devices.length>12)notes.push('SMART limited to first 12 drives')
 if(job.cancelled)throw Error('Cancelled')
 const extra=await probe('Device details',`for p in /sys/class/net/*; do
 [ -e "$p/device" ] || continue
 name=$(basename "$p")
 addr=$(ip -o -4 addr show dev "$name" 2>/dev/null | awk 'NR==1 {split($4,a,"/"); print a[1]}')
 driver=$(readlink "$p/device/driver" 2>/dev/null)
 printf 'NIC|%s|%s|%s|%s|%s\\n' "$name" "$(cat "$p/address" 2>/dev/null)" "$addr" "$(cat "$p/speed" 2>/dev/null)" "$(basename "$driver")"
 done
 for p in /sys/class/nvme/nvme*; do
 [ -r "$p/firmware_rev" ] || continue
 printf 'NVME|%s|%s\\n' "$(basename "$p")" "$(cat "$p/firmware_rev")"
 done
 for p in /sys/class/nvme/nvme*; do
 [ -d "$p/device" ] || continue
 printf 'PCIE|%s|%s|%s|%s|%s\\n' "$(basename "$p")" "$(cat "$p/device/current_link_speed" 2>/dev/null)" "$(cat "$p/device/current_link_width" 2>/dev/null)" "$(cat "$p/device/max_link_speed" 2>/dev/null)" "$(cat "$p/device/max_link_width" 2>/dev/null)"
 done
 for link in /sys/class/ata_link/link*; do
 [ -r "$link/sata_spd" ] || continue
 port=$(dirname "$(readlink -f "$link")")
 for device in /sys/block/sd*; do
 [ -d "$device/device" ] || continue
 case "$(readlink -f "$device/device")" in
 "$port"/*) printf 'SATA|%s|%s|%s\\n' "$(basename "$device")" "$(basename "$link")" "$(cat "$link/sata_spd" 2>/dev/null)";;
 esac
 done
 done
 true`)
 if(job.cancelled)throw Error('Cancelled')
 const result=probeReport(job.hardware+'\n-- SpecDoc devices --\n'+extra,ip,tree,dmi,gpu,smart,notes)
 if(job.storageTest&&!job.cancelled)await storageTest(probe,job.hardware,result.report)
 if(job.cancelled)throw Error('Cancelled')
 reports.set(job,result.report)
 job.preview=result.report.rows
 job.hardware+='\n\n--- Hardware snapshot for HedgeDoc ---\n'+job.preview.map(([k,v])=>k+' — '+v).join('\n')
 job.machineSerial=result.report.keys.system_serial||result.report.keys.chassis_serial||''
 if(notes.length)job.warning=notes.join(' · ')
 return result.parts
}
function bindScan(body,path){
 const input=JSON.parse(body)
 delete input.hardwareReport
 delete input.scanStock
 if(input.versionAction&&(!input.scanId||path!=='/api/builds/edit'))throw Error('Run a fresh discovery first')
 if(input.scanId!==undefined){
   const j=jobs.get(input.scanId),report=reports.get(j)
   if(!report||j.state!=='done'||j.cancelled||Date.now()-j.created>1800000)throw Error('Scan expired. Scan again.')
   if(path==='/api/builds/edit'){
     const target=j.targets.find(t=>t.id===input.id)
     if(input.versionAction==='preview'&&Array.isArray(input.parts)){
       const wanted=new Set(input.parts.map(p=>p.id))
       const stocks=scanStocks.get(j)||[]
       const rows=stocks.filter(x=>wanted.has(x.inventoryId))
       if(rows.length===wanted.size)input.scanStock=rows.map(x=>({inventoryId:x.inventoryId,quantity:x.available,product:x.product,unitCost:x.unitCost,currency:x.currency}))
     }
     if(target?.serial&&target.serial!==j.machineSerial)throw Error('Different machine serial')
     if(!target||!j.machineSerial||(!input.hardwareOnly&&!input.versionAction))throw Error('Choose a build and verify the serial')
     input.revision=target.revision
   }
   input.hardwareReport=report
   delete input.scanId
 }
 const data=JSON.stringify(input)
 if(Buffer.byteLength(data)>32768)throw Error('Report exceeds build request limit')
 return data
}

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
 for(const line of raw.split(/\r?\n/)){const m=line.match(/^(?:sd[a-z]+|nvme\d+n\d+|vd[a-z]+|hd[a-z]+)\s+(.+?)\s+(\d+(?:\.\d+)?[KMGTPE])\s*(\S*)\s*$/);if(m)add('Storage',m[1].trim(),m[1].trim(),1,line,m[3]?[m[3]]:[]);const gpu=line.match(/^\S+\s+(?:VGA compatible controller|3D controller|Display controller):\s+(.+)/);if(gpu&&/\b(?:NVIDIA|AMD|ATI)\b/i.test(gpu[1])&&!/integrated|Radeon Graphics|APU/i.test(gpu[1]))add('GPU',gpu[1],gpu[1],1,line)}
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
function start(input,secure,load,hermes){if(!valid(input.ip))throw Error('Enter an IP in 192.168.1.1–254');if(!/^[a-z_][a-z0-9_-]{0,31}$/.test(input.user||''))throw Error('Invalid SSH username');if(input.password&&(typeof input.password!=='string'||input.password.length>256||/[\r\n]/.test(input.password)))throw Error('Invalid sudo password');if([...jobs.values()].some(j=>j.state==='running'))throw Error('Discovery already running');for(const [id,j] of jobs)if(Date.now()-j.created>1800000)jobs.delete(id);const id=randomUUID(),job={storageTest:input.storageTest==='yes',state:'running',stage:'Collecting hardware',created:Date.now()};jobs.set(id,job);let password=input.password||'';delete input.password;(async()=>{try{const host=input.user+'@'+input.ip;const tunnel=input.connection==='tunnel';job.hardware=await run(job,host,scanCommand,'',30000,tunnel);if(job.cancelled)return;const detected=await collect(job,host,input.ip,password,tunnel);password='';if(job.cancelled)return;job.stage='Reading HedgeDoc inventory';const d=await readInventory(job,load);scanStocks.set(job,d.items);job.targets=(d.builds||[]).filter(t=>t.scanRevision&&t.current!==false).map(t=>({id:t.id,title:t.title,revision:t.scanRevision,serial:t.machineSerial,reserved:t.reserved||[]}));await inventoryReview.scan(job,d,detected,hermes,run,quote);if(!job.cancelled)job.state='done'}catch(e){if(!job.cancelled){job.state='error';job.warning=e.message}}finally{password=''}})();return {id}}
function status(id){const j=jobs.get(id);if(!j)throw Error('Unknown discovery');const {child,cancelled,waitUntil,...data}=j;return {...data,stage:stage(j)}}
function cancel(id){const j=[...jobs.values()].find(job=>job.scanId===id&&job.state==='running')||jobs.get(id);if(!j)throw Error('Unknown discovery');j.cancelled=true;j.state='cancelled';j.child?.kill();return {ok:true}}
function missing(input,load,hermes){
  return inventoryReview.missing(input,load,hermes,jobs,run,quote)
}
module.exports={start,status,cancel,valid,missing,components,batches,bindScan,probeReport,collect};
const nvmeProbe="import glob, json, os, re, subprocess, time\npaths=sorted(p for p in glob.glob('/dev/nvme*') if re.fullmatch(r'/dev/nvme[0-9]+',p))\nata={}\ntry:\n    for d in json.loads(subprocess.check_output(['lsblk','-Jd','-o','NAME,TRAN,SERIAL,MODEL,ROTA'],text=True,timeout=3))['blockdevices']:\n        if re.fullmatch('sd[a-z]+',d['name']) and d.get('tran') in ('sata','ata') and d.get('rota') in (False,0,'0'):\n            ata['/dev/'+d['name']]=d\nexcept Exception:\n    pass\npaths+=sorted(ata)\nif not paths:\n    print(json.dumps(dict(error='No SATA SSDs or NVMe controllers found on the target.')))\nelif not os.access('/usr/sbin/smartctl',os.X_OK):\n    print(json.dumps(dict(error='Install smartmontools on the target machine.')))\nelse:\n    rows=[]\n    end=time.monotonic()+19\n    for path in paths[:12]:\n        row=dict(device=path)\n        if path in ata:\n            row.update(serial=ata[path].get('serial'),model=ata[path].get('model'))\n        rows.append(row)\n        try:\n            remaining=end-time.monotonic()\n            if remaining<1:\n                row['error']='Time limit reached'\n                continue\n            proc=subprocess.run(['/usr/bin/sudo','-n','/usr/sbin/smartctl','-a','-j',path],capture_output=True,text=True,timeout=min(6,remaining))\n            if 'sudo:' in proc.stderr:\n                row['error']='Check non-interactive sudo permission for smartctl -a -j '+path\n                continue\n            data=json.loads(proc.stdout)\n            if path in ata:\n                if not data.get('serial_number') or not data.get('smart_status'):\n                    row['error']='Incomplete SATA SMART data'\n                    continue\n                row.update(model=data.get('model_name'),serial=data['serial_number'],passed=data['smart_status'].get('passed'),\n                    temp=(data.get('temperature') or {}).get('current'),hours=(data.get('power_on_time') or {}).get('hours'))\n                continue\n            health=data.get('nvme_smart_health_information_log') or {}\n            if not health or not data.get('serial_number'):\n                row['error']='Incomplete SMART data. Check controller permissions.'\n                continue\n            row.update(model=data.get('model_name'),serial=data['serial_number'],passed=(data.get('smart_status') or {}).get('passed'),\n                       temp=(data.get('temperature') or {}).get('current',health.get('temperature')),wear=health.get('percentage_used'),\n                       hours=health.get('power_on_hours'),spare=health.get('available_spare'),warning=health.get('critical_warning'),\n                       errors=health.get('media_errors'),unsafe=health.get('unsafe_shutdowns'))\n        except subprocess.TimeoutExpired:\n            row['error']='SMART read timed out'\n        except Exception:\n            row['error']='Cannot read SMART. Check smartmontools and sudo on target.'\n    print(json.dumps(dict(rows=rows,total=len(paths))))\n"
let readingNVMe=false
async function readNVMe(input,exec=run){
 const {ip,user}=input
 if(typeof ip!=='string'||!valid(ip)||ip.split('.').pop()!==String(Number(ip.split('.').pop())))throw Error('Enter a target IP in 192.168.1.1–254')
 if(typeof user!=='string'||!/^[a-z_][a-z0-9_-]{0,31}$/.test(user))throw Error('Invalid SSH username')
 if(readingNVMe)throw Error('SMART check already running. Try again shortly.')
 readingNVMe=true
 try{
  const raw=await exec({},user+'@'+ip,'python3 -I -c '+quote(nvmeProbe),'',32000)
  let result
  try{result=JSON.parse(raw)}catch{throw Error('Invalid SMART response. Check Python 3 on the target.')}
  if(result.error)throw Error(String(result.error).slice(0,180))
  if(!Array.isArray(result.rows)||!result.rows.length||result.rows.length>12)throw Error('No controller results')
  let message=''
  const mode=input.gpuMode||'off'
  if(!['off','file','sample'].includes(mode))throw Error('Choose a VRAM test')
  const index=String(input.gpuIndex??'0')
  if(mode!=='off'&&!/^(?:0|[1-9]\d?)(?:,(?:0|[1-9]\d?))?$/.test(index))throw Error('Use 0 or 0,1 for split transfer')
  if(mode!=='off'&&new Set(index.split(',')).size!==index.split(',').length)throw Error('Select two different GPU indexes')
  if(mode==='file'&&(typeof input.weights!=='string'||input.weights.length>512||!/^\/[^\x00-\x1f]+\.(?:gguf|safetensors)$/i.test(input.weights)))throw Error('Enter the absolute path on the target to a .gguf or .safetensors file')
  function attachGPU(drive,t){
   if(t.gpuError){drive.gpuError=t.gpuError;return}
   if(!(Number.isFinite(t.gpuSecs)&&t.gpuSecs>0&&Number.isSafeInteger(t.gpuBytes)&&t.gpuBytes>0&&/^[a-f0-9]{32}$/.test(t.gpuKey)&&/^(?:synthetic256|[a-f0-9]{64})$/.test(t.gpuSample)))return
   for(const k of ['gpuSecs','gpuName','gpuBytes','gpuSource','gpuSample','gpuKey'])drive[k]=t[k]
  }
  if((input.benchmark===true||mode==='sample')&&result.rows.some(x=>x.serial&&!x.error)){
   for(const x of result.rows)if(x.serial&&!x.error)x.test='No supported writable mount found'
   try{
    const raw=JSON.parse(await exec({},user+'@'+ip,'python3 -I -c '+quote(MULTI_BENCH)+(mode==='sample'?' sample '+index:' live'),'',85000))
    const tests=Array.isArray(raw)?raw:[raw]
    let measured=0
    for(const test of tests){
     if(!/^(?:nvme\d+n\d+|sd[a-z]+)$/.test(test?.device)||!test.serial)continue
     const hits=result.rows.filter(x=>!x.error&&x.device===('/dev/'+test.device.replace(/n\d+$/,''))&&x.serial===test.serial)
     if(hits.length!==1||tests.filter(t=>t.serial===test.serial).length!==1)continue
     const drive=hits[0]
     if(![test.read,test.write].every(v=>Number.isFinite(v)&&v>0)){
      drive.test=test.error||'Incomplete test'
      continue
     }
     drive.test=test.mount||test.device
     if(mode==='sample')attachGPU(drive,test)
     drive.read=test.read;drive.write=test.write
     if(Number.isSafeInteger(test.iops)&&test.iops>0)drive.iops=test.iops
     measured++
    }
    message=measured+' of '+result.rows.length+' drives benchmarked'
   }catch{message='Benchmark unavailable';for(const x of result.rows)if(x.test)x.test='Check SSH and Python 3'}
  }
  if(mode==='file'){
   try{
    const cmd='python3 -I -c '+quote(MULTI_BENCH)+' weights '+index
    const t=JSON.parse(await exec({},user+'@'+ip,cmd,JSON.stringify(input.weights)+'\n',180000))
    const hits=result.rows.filter(x=>x.device==='/dev/'+String(t.device).replace(/n\d+$/,'')&&x.serial&&x.serial===t.serial)
    if(hits.length===1){
     attachGPU(hits[0],t)
     if(hits[0].error)message+=' · SMART permission needed to save'
     message+=' · VRAM transfer complete on '+hits[0].device
    }else message+=' · '+(t.error||'No matching SMART serial for the weight file')
   }catch{message+=' · VRAM test failed or timed out. Check file and target GPU.'}
  }
  return {ip,message,time:new Date().toISOString(),total:result.total,rows:result.rows}
 }finally{readingNVMe=false}
}
module.exports.readNVMe=readNVMe

module.exports.nvmeResearch=(job,host,prompt)=>{
 if(!/^[a-zA-Z0-9_.]+@[a-zA-Z0-9_.-]+$/.test(host))throw Error('Check Hermes host')
 return run(job,host,'/home/hp/.local/bin/hermes --no-restore-cwd chat --toolsets web -q '+quote(prompt),'',180000)
}

