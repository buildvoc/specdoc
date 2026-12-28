"""Sample the inference machine separately from the repository host."""
from pathlib import Path
from threading import Thread, Event
from urllib.parse import urlsplit
import subprocess, shlex, time, json, math

REMOTE = Path(__file__).with_name('pf_sensors.py').read_text()


def aggregate(group,values):
    for key,n in values.items():
        if not isinstance(n,(int,float)) or not math.isfinite(n): continue
        item=group.setdefault(key,dict(low=n,high=n,mean=0,count=0))
        item['count']+=1
        item['low']=min(n,item['low'])
        item['high']=max(n,item['high'])
        item['mean']+=(n-item['mean'])/item['count']


class GPU:
    def __init__(self,base):
        self.ip=urlsplit(base).hostname
        self.collect=Event()
        self.rows={}
        self.info={}
        self.proc=None
        self.power=[]
        self.system={}
        self.disks={}
        self.samples=0
        self.thread=Thread(target=self.read,daemon=True)
    def start(self):
        ssh=['ssh','-T','-oBatchMode=yes','-oStrictHostKeyChecking=yes','-oConnectTimeout=6','-oForwardAgent=no','-oClearAllForwardings=yes']
        key=Path.home()/'.ssh/id_ed25519_memex_model_control'
        if key.is_file(): ssh+=['-i',str(key)]
        try:
            self.proc=subprocess.Popen(ssh+['hp@'+self.ip,'python3 -u -c '+shlex.quote(REMOTE)],stdout=subprocess.PIPE,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True)
            self.thread.start()
        except OSError: pass
    def read(self):
        try:
            self.info=json.loads(self.proc.stdout.readline())
            for line in self.proc.stdout:
                if not self.collect.is_set(): continue
                sample=json.loads(line)
                self.samples+=1
                aggregate(self.system,sample['system'])
                if self.samples==1 or self.samples%2==0:
                    print('@pf '+json.dumps({'memorySample':{'system':self.system,'hardware':self.info}}),flush=True)
                for disk,metrics in sample['disks'].items():
                    aggregate(self.disks.setdefault(disk,{}),metrics)
                try:
                    with open('sensors.jsonl','a') as trace:
                        trace.write(json.dumps(dict(time=time.time(),**sample))+'\n')
                except OSError: pass
                watts=[]
                for idx,uid,name,total,used,temp,util,power,driver,meta in sample['devices']:
                    row=self.rows.setdefault(idx,dict(name=name,uuid=uid,driver=driver,samples=0))
                    row['samples']+=1
                    try: meta['util']=float(util)
                    except ValueError: pass
                    aggregate(row.setdefault('sensors',{}),meta)
                    for k,v in [('total',total),('vram_MiB',used),('temp',temp),('busy_pct',util),('watts',power)]:
                        try: n=float(v)
                        except ValueError: continue
                        if not math.isfinite(n) or n<0: continue
                        row[k]=max(row.get(k,0),n)
                        if k=='watts': watts.append(n)
                if watts and len(watts)==len(sample['devices']): self.power.append(sum(watts))
        except (ValueError,OSError,TypeError): pass
    def finish(self):
        if self.proc:
            if self.proc.poll() is None: self.proc.terminate()
            try: self.proc.wait(2)
            except subprocess.TimeoutExpired: self.proc.kill(); self.proc.wait()
            self.thread.join(2)
        return dict(system=self.system,disks=self.disks,samples=self.samples,peaks=self.rows,hardware=self.info,powerSamples=len(self.power),
                    meanWatts=round(sum(self.power)/len(self.power),2) if self.power else None)
