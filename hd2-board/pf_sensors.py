"""Read-only sampler sent over the existing SSH connection. No target installation."""
from pathlib import Path
import csv, ctypes as C, json, os, re, socket, subprocess, time


def counters():
    cpu, disks, swap = {}, {}, {}
    try:
        for line in Path('/proc/stat').read_text().splitlines():
            if not line.startswith('cpu'): break
            parts = line.split()
            vals = list(map(int, parts[1:9]))
            cpu[parts[0]] = (sum(vals), sum(vals[:3]+vals[5:]), vals[4])
    except (OSError, ValueError, IndexError): pass
    try:
        for line in Path('/proc/diskstats').read_text().splitlines():
            f = line.split()
            if re.fullmatch(r'nvme\d+n\d+|(?:sd|vd|xvd)[a-z]+|mmcblk\d+', f[2]):
                disks[f[2]] = tuple(int(f[i]) for i in (5,9,12,3,7))
    except (OSError, ValueError, IndexError): pass
    try:
        for line in Path('/proc/vmstat').read_text().splitlines():
            key,val = line.split()
            if key in ('pswpin','pswpout'): swap[key]=int(val)
    except (OSError, ValueError): pass
    return time.monotonic(), cpu, disks, swap


def measure(prev, curr):
    now,cpu,disks,swap = curr
    dt = now-prev[0]
    fields, storage, cores = {}, {}, []
    if dt <= 0: return fields,storage
    for key,values in cpu.items():
        if key not in prev[1]: continue
        total,busy,wait = [a-b for a,b in zip(values,prev[1][key])]
        if total<=0 or min(busy,wait)<0: continue
        if key=='cpu':
            fields.update(cpu=100*busy/total,iowait=100*wait/total)
        else: cores.append(100*busy/total)
    if cores: fields['core']=max(cores)
    for name,values in disks.items():
        if name not in prev[2]: continue
        read,write,busy,reads,writes=[a-b for a,b in zip(values,prev[2][name])]
        if min(read,write,busy,reads,writes)<0: continue
        storage[name]=dict(read=read/2048/dt,write=write/2048/dt,busy=min(100,busy/10/dt),iops=(reads+writes)/dt)
    for k,v in swap.items():
        if k in prev[3] and v>=prev[3][k]:
            fields[k]=(v-prev[3][k])*os.sysconf('SC_PAGE_SIZE')/1048576/dt
    try:
        m={k:int(v.split()[0])/1024 for k,v in (line.split(':',1) for line in Path('/proc/meminfo').read_text().splitlines())}
        fields.update(used=m['MemTotal']-m['MemAvailable'],available=m['MemAvailable'],
                      swap=m['SwapTotal']-m['SwapFree'],swapTotal=m['SwapTotal'])
    except (OSError,KeyError,ValueError): pass
    return fields,storage


def nvml():
    try:
        lib=C.CDLL('libnvidia-ml.so.1')
        if lib.nvmlInit_v2()==0: return lib
    except (AttributeError,OSError): pass


def pcie(lib,uid):
    rates={}
    if lib is None: return rates
    try:
        dev=C.c_void_p()
        if lib.nvmlDeviceGetHandleByUUID(uid.encode(),C.byref(dev)): return rates
        for counter,key in enumerate(('tx','rx')):
            value=C.c_uint()
            if lib.nvmlDeviceGetPcieThroughput(dev,counter,C.byref(value))==0:
                rates[key]=value.value
    except (AttributeError,OSError): pass
    return rates


def smi(arg):
    return subprocess.check_output(['nvidia-smi',*arg],timeout=4,text=True,stderr=subprocess.DEVNULL)


def query_fields():
    try: supported=smi(['--help-query-gpu'])
    except (OSError,subprocess.SubprocessError): return {}
    options=dict(clock='clocks.current.graphics',memoryClock='clocks.current.memory',
                 generation='pcie.link.gen.current',width='pcie.link.width.current')
    fields={k:v for k,v in options.items() if '"'+v+'"' in supported}
    for reason in ['sw_power_cap','hw_slowdown','sw_thermal_slowdown','hw_thermal_slowdown',
                   'hw_power_brake_slowdown','sync_boost','applications_clocks_setting','display_clock_setting']:
        for prefix in ('clocks_event_reasons.','clocks_throttle_reasons.'):
            if '"'+prefix+reason+'"' in supported:
                fields['reason_'+reason]=prefix+reason
                break
    return fields


def gpus(fields,lib):
    required='index,uuid,name,memory.total,memory.used,temperature.gpu,utilization.gpu,power.draw,driver_version'
    for extra in ([fields,{}] if fields else [{}]):
        try:
            data=smi(['--query-gpu='+','.join([required,*extra.values()]),'--format=csv,noheader,nounits'])
            break
        except FileNotFoundError: return []
        except (OSError,subprocess.SubprocessError):
            if not extra: return []
            fields.clear()
    rows=[]
    for row in csv.reader(data.splitlines(),skipinitialspace=True):
        if len(row)<9: continue
        meta=pcie(lib,row[1])
        for k,v in zip(extra,row[9:]):
            if k.startswith('reason_'):
                if v.strip().lower() in ('active','not active','yes','no'):
                    meta[k]=int(v.strip().lower() in ('active','yes'))
            elif v.strip().isdigit(): meta[k]=int(v)
        rows.append(row[:9]+[meta])
    return rows


def main():
    info={'machine':socket.gethostname()}
    try:
        info['ram']=round(int(Path('/proc/meminfo').read_text().split()[1])/1048576,1)
        info['cpu']=next(l.split(':',1)[1].strip() for l in Path('/proc/cpuinfo').read_text().splitlines() if l.startswith('model name'))
    except (OSError,ValueError,StopIteration): pass
    print(json.dumps(info),flush=True)
    lib=nvml()
    fields=query_fields()
    prev=counters()
    while True:
        time.sleep(1)
        devices=gpus(fields,lib)
        curr=counters()
        system,disks=measure(prev,curr)
        prev=curr
        print(json.dumps(dict(system=system,disks=disks,devices=devices)),flush=True)


if __name__=='__main__': main()
