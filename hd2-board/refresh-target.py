"""Executed over SSH on the selected host. No persistent process or service."""
import json, pathlib, subprocess, sys, urllib.request, time, threading

request = json.load(sys.stdin)
base = 'http://127.0.0.1:%d/v1/' % {'llama': 8080, 'ollama': 11434}[request['engine']]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


http = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())


def api(path, data=None):
    body = json.dumps(data).encode() if data else None
    req = urllib.request.Request(base + path, body, {'Content-Type': 'application/json'})
    with http.open(req, timeout=1800 if data else 20) as res:
        return json.load(res)


def sample():
    while not stop.is_set():
        try:
            csv = subprocess.check_output(['nvidia-smi',
                '--query-gpu=index,name,utilization.gpu,memory.used,power.draw',
                '--format=csv,noheader,nounits'], timeout=4, text=True)
        except (OSError, subprocess.SubprocessError):
            break
        for row in csv.splitlines():
            fields = [x.strip() for x in row.split(',')]
            if len(fields) != 5:
                continue
            gpu = peaks.setdefault(fields[0], {'name': fields[1]})
            for key, val in zip(('busy_pct', 'vram_MiB', 'watts'), fields[2:]):
                try:
                    gpu[key] = max(gpu.get(key, 0), float(val))
                except ValueError:
                    pass
        stop.wait(1)


if request['op'] == 'source':
    # Dynamic target v1
    import io, re, tarfile, hashlib, os
    selected = pathlib.Path(request['directory'])
    base_dir = pathlib.Path('/data/projects').resolve(strict=True)
    root = selected.resolve(strict=True)
    if not selected.is_absolute() or '..' in selected.parts or base_dir not in root.parents or root != selected or not root.is_dir():
        sys.exit('Select a real project directory under /data/projects')
    extensions = set('rs py pyw js ts vue go jsx tsx mjs cjs sql svelte astro css scss less html htm c h cpp hpp cc cs java kt kts rb php sh bash lua swift dart ex exs erl hs pl ps1 scala zig r jl clj fs vb proto graphql md rst toml cmake groovy sol elm m mm cu cuh ipynb'.split())
    names = {'Dockerfile','Containerfile','Makefile','Caddyfile','package.json','tsconfig.json','requirements.txt','Gemfile','go.mod','pom.xml','composer.json','build.gradle','pnpm-workspace.yaml'}
    skip = {'.git','node_modules','__pycache__','dist','vendor','coverage','build','target','venv','user-data','uploads','secrets','credentials','backup','backups','logs'}
    source = {}
    total = 0
    def accepted(path):
        return (not any(part.startswith('.') or part.lower() in skip or '.backup' in part for part in path.parts)
                and not re.search(r'(?i)(secret|password|credential|private[-_]?key|\.min\.)', path.name)
                and (path.suffix[1:].lower() in extensions or path.name in names))
    def add(name,raw):
        global total
        if b'\0' in raw or not raw.strip(): return
        total += len(raw)
        if total > 64*1024*1024: sys.exit('Over 64 MiB of source. Select a smaller project.')
        source[name]=raw.decode('utf-8','replace')
    origin=''
    if (root/'.git').exists():
        def git(*args):
            return subprocess.check_output(['git',*args],cwd=root,text=True).strip()
        pin=git('rev-parse','--verify','HEAD')
        value=subprocess.run(['git','remote','get-url','origin'],cwd=root,text=True,capture_output=True).stdout.strip()
        match=re.fullmatch(r'(?:https://|git@|ssh://git@)(github\.com|gitlab\.com)[:/]([\w.-]+(?:/[\w.-]+)+)',value)
        if match and all(re.fullmatch('[A-Za-z0-9_][A-Za-z0-9._-]*',x) for x in match[2].split('/')):
            origin='https://'+match[1]+'/'+match[2].removesuffix('.git')
        proc=subprocess.Popen(['git','archive','--format=tar',pin],cwd=root,stdout=subprocess.PIPE)
        try:
            with tarfile.open(fileobj=proc.stdout,mode='r|') as archive:
                for member in archive:
                    path=pathlib.PurePosixPath(member.name)
                    if member.isfile() and member.size<=2000000 and accepted(path):
                        add(member.name,archive.extractfile(member).read())
        finally:
            proc.stdout.close()
            code=proc.wait()
        if code: sys.exit('Cannot read committed Git snapshot')
    else:
        for folder,dirs,files in os.walk(root):
            dirs[:]=[d for d in dirs if not d.startswith('.') and d.lower() not in skip and not (pathlib.Path(folder)/d/'.git').exists()]
            for name in files:
                f=pathlib.Path(folder)/name
                rel=f.relative_to(root)
                if accepted(rel) and not f.is_symlink() and f.is_file() and f.stat().st_size<=2000000:
                    add(str(rel),f.read_bytes())
        pin=hashlib.sha256(json.dumps(source,sort_keys=True).encode()).hexdigest()
    if not source: sys.exit('No supported source files found in the selected directory')
    if request.get("snapshot_only"):
        print(json.dumps(dict(files=source, pin=pin, origin=origin)))
        sys.exit(0)
    models = [m['id'] for m in api('models')['data']]
    model = request['model'] or (models[0] if len(models) == 1 else '')
    if not model or model not in models:
        sys.exit('Choose a model ID from ' + ', '.join(models)[:300])
    print(json.dumps(dict(files=source, pin=pin, model=model, origin=origin)))
elif request['op'] == 'chat':
    peaks, stop = {}, threading.Event()
    thread = threading.Thread(target=sample, daemon=True)
    thread.start()
    start = time.monotonic()
    try:
        payload = dict(
            model=request['model'],
            temperature=0.7,
            messages=[dict(role='user', content=request['prompt'])]
        )
        try:
            result = api('chat/completions', payload)
        except TimeoutError:
            sys.exit('Model did not reply within 1800 seconds. Check the target inference service.')
    finally:
        elapsed = time.monotonic() - start
        stop.set()
        thread.join(5)
    choice = result['choices'][0]
    if choice.get('finish_reason') == 'length' or not choice['message']['content']:
        sys.exit('Truncated or empty response. Finish: %s, usage: %s' % (choice.get('finish_reason'), result.get('usage')))
    print(json.dumps(dict(content=choice['message']['content'], peaks=peaks,
                          seconds=elapsed, usage=result.get('usage') or {})))
