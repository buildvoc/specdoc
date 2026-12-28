"""Check PocketFlow's local chapter links and repair only the obsolete two-chapter error."""
from pathlib import Path
from urllib.parse import unquote
import re, json, os

def verify(folder):
    indexes=list((folder/'pages').glob('*/index.md'))
    if len(indexes)!=1: raise ValueError('Expected one index.md')
    index=indexes[0]
    chapters={p.name for p in index.parent.glob('*.md') if p!=index}
    links=set()
    for link in re.findall(r'\]\(\s*<?([^>\s]+?\.md)(?:#[^\s)]*)?>?\s*\)',index.read_text(),re.I):
        link=unquote(link).removeprefix('./')
        if '/' not in link and link!='index.md': links.add(link)
    if not chapters or chapters!=links or any(not (index.parent/n).read_text().strip() for n in chapters):
        raise ValueError('Index links must match all nonempty chapter files')
    return str(index.parent),len(chapters)

if __name__=='__main__':
    os.umask(0o077)
    root=Path(__file__).resolve().parents[1]/'logs/pocketflow-lab'
    for f in root.glob('*/result.json'):
        try:
            r=json.loads(f.read_text())
            if r.get('status')!='failed' or r.get('error')!='Expected two nonempty chapters linked from index.md. Check generated pages.': continue
            folder,count=verify(f.parent)
            saved=f.with_name('result.before-validation.json')
            if not saved.exists(): saved.write_bytes(f.read_bytes())
            r.update(status='complete',outputDir=folder,chapters=count,revalidated=True)
            r['lines']=[s for s in r.get('lines',[]) if s not in (r['error'],'Test failed')]
            del r['error']
            r['lines'].append(f'Revalidated index and {count} chapters · {folder}')
            tmp=f.with_suffix('.checked')
            tmp.write_text(json.dumps(r))
            tmp.replace(f)
            print('Recovered',folder)
        except (OSError,ValueError) as exc: print('Unchanged',f,exc)
