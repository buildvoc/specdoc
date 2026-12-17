"""SpecDoc's tool-free task planner, run inside the installed Hermes runtime.
No agent tools, no sessions, no writes, no credentials changed.
"""
import json
import sys
from contextlib import redirect_stdout


def main():
    from hermes_cli.config import load_config
    from agent.auxiliary_client import call_llm
    config = load_config()
    model = config.get('model', {})
    if not isinstance(model, dict) or model.get('provider') != 'custom':
        raise RuntimeError('Expected the verified local Hermes custom provider')
    base = str(model.get('base_url', '')).rstrip('/')
    name = model.get('default')
    if base != 'http://127.0.0.1:8080/v1' or not isinstance(name, str) or not name:
        raise RuntimeError('Hermes must use the local llama.cpp endpoint on port 8080')
    if '--check' in sys.argv:
        print(json.dumps({'ok': True, 'model': name, 'base_url': base}))
        return
    data = json.loads(sys.stdin.read(131073))
    instructions = data['instructions']
    user_input = data['input']
    parts = []
    streaming = '--stream-events' in sys.argv
    wire = sys.stdout

    def emit(kind, **fields):
        print(json.dumps({'type': kind, **fields}, ensure_ascii=True), file=wire, flush=True)
    # The pinned Hermes version's streaming auxiliary call skips the cross-provider
    # fallback ladder. Explicit local provider and no tools; no arbitrary agent execution.
    if streaming:
        emit('status', text='Local Hermes provider: ' + name)
        emit('status', text='Mode: auxiliary planner; Hermes skills: none loaded; agent tools: disabled')
        emit('status', text='Waiting for model output (reasoning is shown only if the provider emits it)…')
    seen_reasoning = False
    reasoning_buffer = ""
    with redirect_stdout(sys.stderr):
        stream = call_llm(provider='custom', model=name, base_url=base,
                          api_key='local', api_mode='chat_completions',
                          messages=[{'role': 'system', 'content': instructions},
                                    {'role': 'user', 'content': user_input}],
                          tools=None, max_tokens=1536, temperature=0.15,
                          timeout=100, stream=True)
        try:
            for event in stream:
                for choice in (getattr(event, 'choices', None) or []):
                    delta = getattr(choice, 'delta', None)
                    reasoning = getattr(delta, 'reasoning_content', None)
                    if not isinstance(reasoning, str) or not reasoning:
                        reasoning = getattr(delta, 'reasoning', None)
                    if isinstance(reasoning, str) and reasoning:
                        seen_reasoning = True
                        reasoning_buffer += reasoning
                        compact = ' '.join(reasoning_buffer.split())
                        repeated = any(compact[-n:] == compact[-2*n:-n] == compact[-3*n:-2*n]
                                       for n in range(60, min(500, len(compact)//3)+1))
                        if repeated or len(reasoning_buffer) > 6000:
                            message = 'Hermes reasoning loop or budget limit reached. No changes written. Retry with a shorter request.'
                            if streaming:
                                emit('error', error=message)
                                return
                            raise RuntimeError(message)
                        if streaming:
                            emit('reasoning', text=reasoning)
                    content = getattr(delta, 'content', None)
                    if isinstance(content, str):
                        parts.append(content)
                        if streaming and content:
                            emit('delta', text=content)
        finally:
            close = getattr(stream, 'close', None)
            if callable(close):
                close()
    result = ''.join(parts).strip()
    if result.startswith('```') and result.endswith('```'):
        result = '\n'.join(result.splitlines()[1:-1]).strip()
    parsed = json.loads(result)
    if streaming:
        if not seen_reasoning:
            emit('status', text='Provider emitted no separate reasoning text.')
        emit('result', result=parsed)
    else:
        print(json.dumps({'result': parsed}, ensure_ascii=False))


if __name__ == '__main__':
    main()
