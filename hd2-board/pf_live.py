"""Translate streamed chat completions into the response expected by PocketFlow."""
import json, re, time

def visible(text):
    # Drop tagged thinking and incomplete control tags before emitting a preview.
    text=re.sub(r'<think(?:ing)?>.*?(?:</think(?:ing)?>|$)','',text,flags=re.I|re.S)
    text=re.sub(r'<\|channel>.*?(?:<channel\|>|$)','',text,flags=re.I|re.S)
    return re.sub(r'<[^>]*$','',text)

def stream(session,endpoint,body,timeout,event,stop):
    start=time.monotonic()
    result=session.post(endpoint,json={**body,'stream':True,'stream_options':{'include_usage':True}},
                        timeout=timeout,stream=True,allow_redirects=False)
    if result.status_code!=200: return result
    if 'application/json' in result.headers.get('Content-Type','').lower():
        event(liveMode='buffered')
        return result
    pieces=[]
    timings={}
    usage={}
    reason=None
    size=0
    last=0
    done=False
    with result:
        for line in result.iter_lines(chunk_size=128):
            if time.monotonic()-start>timeout[1]: stop('Live request timed out')
            if not line.startswith(b'data:'): continue
            raw=line[5:].strip()
            if not raw: continue
            if raw==b'[DONE]':
                done=True
                break
            chunk=json.loads(raw)
            if chunk.get('error'): stop('Inference stream failed')
            timings.update(chunk.get('timings') or {})
            usage.update(chunk.get('usage') or {})
            for choice in chunk.get('choices') or []:
                if choice.get('index',0)!=0: continue
                reason=choice.get('finish_reason') or reason
                text=(choice.get('delta') or {}).get('content')
                if not isinstance(text,str) or not text: continue
                size+=len(text)
                if size>4000000: stop('Live response too large')
                pieces.append(text)
                if time.monotonic()-last>=0.25:
                    event(liveText=visible(''.join(pieces))[-2500:])
                    last=time.monotonic()
    if not done and not reason: stop('Inference stream interrupted')
    text=visible(''.join(pieces))
    event(liveText=text[-2500:])
    data=dict(usage=usage,timings=timings,choices=[dict(message=dict(role='assistant',content=text),finish_reason=reason)])
    result._content=json.dumps(data).encode('utf-8')
    result._content_consumed=True
    result.encoding='utf-8'
    return result
