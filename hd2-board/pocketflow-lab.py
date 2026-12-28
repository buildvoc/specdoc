"""Run the installed PocketFlow in a private scratch directory, instrumenting HTTP only here."""
import json, os, pathlib, re, runpy, shlex, subprocess, sys, tempfile, time
import requests
from pf_check import verify
from pf_gpu import GPU

root = pathlib.Path(__file__).resolve().parents[1]
engine = root / 'pocketflow'
cfg = json.load(sys.stdin)
out = pathlib.Path.cwd()
url = cfg['base']
gpu=GPU(url)
os.umask(0o077)

def event(**fields):
    print('@pf ' + json.dumps(fields), flush=True)

def stop(reason):
    event(error=str(reason)[:300])
    raise SystemExit(1)

def source():
    worker = (root/'hd2-board/refresh-target.py').read_text()
    cmd = ['ssh','-T','-oBatchMode=yes','-oStrictHostKeyChecking=yes','-oConnectTimeout=8',
           '-oForwardAgent=no','-oClearAllForwardings=yes','hp@192.168.1.'+cfg['host'],
           'python3 -c '+shlex.quote(worker)]
    data = dict(op='source',engine='llama',directory=cfg['directory'],snapshot_only=True)
    p = subprocess.run(cmd, input=json.dumps(data),text=True,capture_output=True,timeout=180)
    if p.returncode:
        stop('Source unavailable. Check SSH access, directory and permissions on .'+cfg['host'])
    return json.loads(p.stdout)

def prepare(snapshot, folder):
    files = snapshot['files']
    selected = []
    remaining = min(cfg['chars']//2,cfg['context']//2) if cfg['sample'] else None
    for name in sorted(files):
        rel = pathlib.PurePosixPath(name)
        if rel.is_absolute() or '..' in rel.parts or not re.fullmatch(r'[\w./@+() -]+',name): continue
        if rel.suffix.lower() not in '.py .vue .ts .js .jsx .tsx .mjs .cjs .rs .go .java .rb .c .cpp .h .cs .swift .kt .sh .php .svelte'.split(): continue
        content = files[name]
        if remaining is not None:
            size = len(content.encode())
            if size > remaining: continue
            remaining -= size
        path = folder/rel
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_text(content)
        selected.append(name)
        if cfg['sample'] and len(selected)>=8: break
    if not selected: stop('No whole source files fit. Choose a smaller project or increase the budget.')
    (out/'manifest.json').write_text(json.dumps(dict(revision=snapshot['pin'],files=selected),indent=2))
    event(revision=snapshot['pin'],files=len(selected))
    return sorted({'*'+pathlib.Path(n).suffix for n in selected})

post = requests.post
session = requests.Session()
session.trust_env = False

def measured(endpoint, **kwargs):
    if endpoint != url+'/chat/completions': stop('Unexpected PocketFlow endpoint')
    body = kwargs['json']
    text = '\n'.join(m['content'] for m in body['messages'])
    if len(text)>cfg['chars']:
        stop(f'Prompt has {len(text)} characters. Limit {cfg["chars"]}. Select Sample or a smaller folder.')
    tokens = len(text.encode())
    method = 'byte estimate'
    if not cfg['ollama']:
        try:
            r = session.post(url[:-3]+'/tokenize',json={'content':text},timeout=15,allow_redirects=False)
            if r.status_code == 200:
                tokens = len(r.json()['tokens'])
                method = 'tokenizer'
        except (requests.RequestException,KeyError,TypeError,ValueError): pass
    available = cfg['context']-tokens-256
    print(f'Prompt {tokens} ({method}) · context {cfg["context"]}',flush=True)
    if available < 1024: stop('Insufficient context for this prompt plus reply. Choose Sample or a smaller directory.')
    body.update(temperature=cfg['temperature'],model=cfg['model'],max_tokens=available)
    if not cfg['ollama']: body['cache_prompt']=cfg['cache']
    gpu.collect.set()
    start=time.monotonic()
    try:
        if cfg.get('live'):
            from pf_live import stream
            result=stream(session,endpoint,body,(10,cfg['timeout']),event,stop)
        else:
            result=session.post(endpoint,json=body,timeout=(10,cfg['timeout']),allow_redirects=False)
    except requests.RequestException as exc: stop('Inference '+type(exc).__name__)
    finally: gpu.collect.clear()
    elapsed=time.monotonic()-start
    if result.status_code!=200:
        try: err=result.json().get('error',{})
        except ValueError: err={}
        extra=''
        if isinstance(err,dict) and err.get('n_ctx'):
            extra=f" · prompt {err.get('n_prompt_tokens')} / context {err['n_ctx']}"
        stop(f'Inference HTTP {result.status_code}'+extra)
    try:
        data=result.json()
        choice=data['choices'][0]
        usage=data.get('usage') or {}
        timing=data.get('timings') or {}
        event(call=dict(prefill=timing.get('prompt_per_second'),decodeMs=timing.get('predicted_ms'),seconds=round(elapsed,3),prompt=usage.get('prompt_tokens'),
              output=usage.get('completion_tokens'),decode=timing.get('predicted_per_second'),
              finish=choice.get('finish_reason')))
        if choice.get('finish_reason')=='length': stop('Reply exhausted the available context.')
        if cfg.get('live') and isinstance(choice['message'].get('content'),str):
            from pf_live import visible
            event(liveText=visible(choice['message']['content'])[-2500:])
        if not choice['message'].get('content'): stop('Model returned an empty reply.')
    except (ValueError,TypeError,KeyError,IndexError): stop('Malformed inference response')
    return result

def main():
    print('Reading source from .'+cfg['host'],flush=True)
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        patterns=prepare(source(),pathlib.Path(tmp))
        os.environ.update(LLM_PROVIDER='LLAMA',LLAMA_BASE_URL=url[:-3],LLAMA_MODEL=cfg['model'],
                          LLAMA_API_KEY='',LOG_DIR=str(out/'private-logs'),PYTHONDONTWRITEBYTECODE='1')
        sys.path.insert(0,str(engine))
        sys.argv=['main.py','--dir',tmp,'--name',cfg['directory'].split('/')[-1],
                  '--output',str(out/'pages'),'--include',*patterns,'--max-abstractions','2','--no-cache']
        gpu.start()
        requests.post=measured
        try:
            runpy.run_path(str(engine/'main.py'),run_name='__main__')
        except SystemExit as exc:
            if exc.code: raise
        finally:
            requests.post=post
            event(telemetry=gpu.finish())
        try: folder,count=verify(out)
        except ValueError as e: stop(e)
        event(outputDir=folder,chapters=count)
if __name__=='__main__':
    try: main()
    except Exception as exc: stop('PocketFlow failed at the last stage ('+type(exc).__name__+')')
