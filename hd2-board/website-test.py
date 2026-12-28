"""One model call per website, using the same inference-host sampler as PocketFlow."""
from pathlib import Path
import json, os, re, sys, time
import requests
from pf_gpu import GPU

os.umask(0o077)
cfg=json.load(sys.stdin)
session=requests.Session()
session.trust_env=False
base=cfg['base']
gpu=GPU(base)
clock=time.monotonic
system=('Return one complete standalone HTML document with inline CSS and JavaScript. '
        'No Markdown, external assets, network calls, or navigation to other sites. '
        'The booking interaction must be a local demo with no real submissions or storage.')
messages=[dict(role='system',content=system),dict(role='user',content=cfg['prompt'])]

def event(**fields):
    print('@pf '+json.dumps(fields),flush=True)

def fail(message):
    event(error=message)
    raise SystemExit(1)

def read_stream(response,start):
    parts=[]
    first=None
    finish=None
    usage={}
    timing={}
    size=0
    last=start
    sent=0
    preview_at=0
    done=False
    for line in response.iter_lines(chunk_size=64):
        now=clock()
        if now-start>cfg['timeout']: fail('Website generation exceeded the configured time.')
        if not line.startswith(b'data:'): continue
        raw=line[5:].strip()
        if raw==b'[DONE]':
            done=True
            break
        if not raw: continue
        chunk=json.loads(raw)
        if chunk.get('error'): fail('Inference server reported a streaming error.')
        usage.update(chunk.get('usage') or {})
        timing.update(chunk.get('timings') or {})
        for choice in chunk.get('choices') or []:
            if choice.get('index',0)!=0: continue
            finish=choice.get('finish_reason') or finish
            content=(choice.get('delta') or {}).get('content')
            if not content: continue
            if first is None:
                first=round(now-start,3)
                event(stage=f'First visible text after {first} s')
            size+=len(content)
            if size>4000000: fail('Generated page exceeds the preview size limit.')
            parts.append(content)
        if cfg.get('live') and len(parts)>sent and now-preview_at>=0.4:
            event(htmlDelta=''.join(parts[sent:]))
            sent=len(parts)
            preview_at=now
        if now-last>5:
            event(stage=f'Generating website · {size:,} visible characters · {int(now-start)} s')
            last=now
    if cfg.get('live') and len(parts)>sent: event(htmlDelta=''.join(parts[sent:]))
    if not done and finish is None: fail('Response stream ended unexpectedly.')
    return ''.join(parts),finish,usage,timing,first

def generate():
    text='\n'.join(m['content'] for m in messages)
    if len(text)>cfg['chars']: fail('Increase the prompt character limit.')
    estimate=len(text.encode())
    if not cfg['ollama']:
        try:
            res=session.post(base[:-3]+'/tokenize',json={'content':text},timeout=12,allow_redirects=False)
            if res.status_code==200: estimate=len(res.json()['tokens'])
        except (KeyError,ValueError,TypeError,requests.RequestException): pass
    budget=cfg['context']-estimate-256
    if budget<1024: fail('Increase the context budget for this website.')
    payload=dict(model=cfg['model'],temperature=cfg['temperature'],messages=messages,
                 stream=True,stream_options={'include_usage':True},max_tokens=budget)
    if not cfg['ollama']: payload['cache_prompt']=cfg['cache']
    event(stage='Generating Cedar Street Bikes · one request',generation=dict(system=system,maxTokens=budget))
    gpu.start()
    try:
        gpu.collect.set()
        start=clock()
        with session.post(base+'/chat/completions',json=payload,stream=True,allow_redirects=False,
                          timeout=(10,cfg['timeout'])) as response:
            if response.status_code!=200: fail(f'Website generation HTTP {response.status_code}')
            if 'application/json' in response.headers.get('Content-Type','').lower():
                data=response.json()
                choice=data['choices'][0]
                content=choice['message'].get('content') or ''
                reason=choice.get('finish_reason')
                usage,timing,first=data.get('usage') or {},data.get('timings') or {},None
            else:
                content,reason,usage,timing,first=read_stream(response,start)
            elapsed=clock()-start
    finally:
        gpu.collect.clear()
        event(telemetry=gpu.finish())
    event(call=dict(seconds=round(elapsed,3),firstText=first,finish=reason,
          prompt=usage.get('prompt_tokens',timing.get('prompt_n')),
          output=usage.get('completion_tokens',timing.get('predicted_n')),
          prefill=timing.get('prompt_per_second'),decode=timing.get('predicted_per_second'),
          decodeMs=timing.get('predicted_ms'),promptMs=timing.get('prompt_ms'),
          cached=(usage.get('prompt_tokens_details') or {}).get('cached_tokens')))
    if reason=='length': fail('Website truncated. Increase the context budget.')
    if reason not in ('stop',None): fail('Generation did not finish normally.')
    content=re.sub(r'<think>.*?</think>','',content,flags=re.S|re.I)
    start_tag=re.search(r'<!doctype\s+html\b|<html\b',content,re.I)
    end_tags=list(re.finditer(r'</html\s*>',content,re.I))
    if not start_tag or not end_tags: fail('Model did not return a complete HTML document.')
    html=content[start_tag.start():end_tags[-1].end()]
    if not re.search(r'<body\b',html,re.I): fail('Missing website body.')
    if len(html.encode())>4000000: fail('Page too large for preview.')
    Path('website.html').write_text(html,encoding='utf-8')
    event(websiteBytes=len(html.encode()),stage='Website saved · ready for review')

if __name__=='__main__':
    try: generate()
    except Exception as e: fail('Website generation failed ('+type(e).__name__+')')
