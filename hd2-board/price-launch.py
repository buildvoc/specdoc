"""Read the existing Hermes launcher to select its managed interpreter."""
import os,re,sys,json
from pathlib import Path
root=Path('/data/projects/hermes-agent')
launcher=root/'.hermes/bin/hermes'
try:
    line=launcher.read_text().splitlines()
    match=next((m for s in line if (m:=re.match(r'^exec\s+(/[^\s]+/python[0-9.]*)\s+-I\s+-c\s',s))),None)
    if not match:raise RuntimeError()
    exe=Path(match[1]).resolve(strict=True)
    if not exe.is_relative_to((Path.home()/'.hermes/tools').resolve()) and not exe.is_relative_to(root):
        raise RuntimeError()
    os.execv(str(exe),[str(exe),'-I','-c',worker,component])
except Exception:
    print('PRICE_RESULT: '+json.dumps({'listings':[],'notes':'Cannot locate the managed Hermes Python runtime. Check the remote launcher.'}))
