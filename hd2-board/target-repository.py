"""Run on the selected benchmark host over SSH. No controller registry writes."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

projects = Path('/data/projects')
os.environ['GIT_TERMINAL_PROMPT'] = '0'


def git(*args):
    result = subprocess.run(['git', *args], capture_output=True, text=True, timeout=150)
    if result.returncode:
        raise ValueError('Git ' + args[0] + ' failed. Check GitHub access and target permissions.')
    return result.stdout.strip()


def handle(data):
    if data['op']=='list':
        return dict(repositories=[dict(id=p.name,path=str(p)) for p in sorted(projects.iterdir())
            if not p.name.startswith('.') and p.is_dir() and not p.is_symlink()])
    if data['op']!='add': raise ValueError('Invalid action')
    url=data.get('url') or ''
    if not re.fullmatch(r'https://(?:github\.com|gitlab\.com)/[\w-][\w.-]*(?:/[\w-][\w.-]*)+',url):
        raise ValueError('Use a GitHub or GitLab HTTPS repository URL')
    name=url.split('/')[-1].removesuffix('.git')
    dest=projects/name
    if not name or dest.is_symlink() or dest.parent!=projects: raise ValueError('Invalid destination')
    existing=dest.exists()
    if existing:
        if not (dest/'.git').exists() or git('-C',str(dest),'remote','get-url','origin').removesuffix('.git')!=url.removesuffix('.git'):
            raise ValueError('Existing directory differs. Use Repositories to select it.')
    else:
        git('clone','--single-branch','--',url,str(dest))
    return dict(path=str(dest),existing=existing)


try:
    print(json.dumps(dict(ok=True, **handle(json.load(sys.stdin)))))
except (OSError, ValueError, KeyError, subprocess.TimeoutExpired) as exc:
    print(json.dumps(dict(ok=False, error=str(exc)[:350])))
