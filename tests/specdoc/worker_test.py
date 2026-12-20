import runpy,tempfile,json
from pathlib import Path
m=runpy.run_path('hd2-board/price-worker.py')
def row(i,s):
    return {'title':'Intel i3-8100','description':s,'url':'https://www.ebay.co.uk/itm/'+str(10000000000+i)}
rows=[row(i,'£'+str(p)+'.00') for i,p in enumerate([5,11,77,25,159])]
rows.extend([row(6,'Sold for £13.50'),row(7,'## Price\n£10.75\n10 sold'),row(8,'Sold price: £1,320.00'),row(9,'No price'),row(10,'People who viewed this item also viewed\nSold for £5.00'),row(11,'Best offer accepted £70'),row(12,'£23.00 - £44.00'),row(13,'£1.00 postage'),row(14,'GBP 25.00 or GBP 12.00'),rows[0]])
with tempfile.TemporaryDirectory() as td:
    folder=Path(td)
    r=m['run']({'product':'Intel i3-8100'},lambda **k:{'data':{'web':rows if k['limit']==40 else []}},{},folder,lambda c,i,o:[v[0] for v in o.values()][:7])
    a=r['audit']
    assert a['candidates']==8 and a['selected']==7,a
    assert a['returned']==sum(a['reasons'].values())+a['candidates']
    assert r['listings'][5]['type']=='sold' and r['listings'][6]['type']=='asking'
    assert m['inspect_row'](rows[7])[1]['price']==1320
    assert json.loads((folder/'analysis.json').read_text())['audit']==a
    assert (folder/'filter.json').exists()
assert not m['candidates']([row(1,'£25.00'),row(1,'£28.00')])
from threading import Barrier
gate=Barrier(4)
def search(query,limit):
    gate.wait(timeout=3)
    prefix,suffix=next(((p,s) for d,p,s in [('vinted.co.uk','www.vinted.co.uk/items/','-cpu'),('facebook.com','www.facebook.com/marketplace/item/','/'),('aliexpress.com','www.aliexpress.com/item/','.html')] if 'site:'+d in query),('www.ebay.co.uk/itm/',''))
    return {'data':{'web':[dict(title='Intel i3-8100 Surrey',url='https://'+prefix+str(10000000000+i)+suffix,description='£25.00') for i in range(limit+3)]}}
with tempfile.TemporaryDirectory() as td:
    batches=[]
    def review(c,i,o):
        batches.append(len(o))
        return [v[0] for v in o.values()]
    r=m['run']({'product':'Intel i3-8100'},search,{},Path(td),review)
    a=r['audit']
    assert batches==[20]*5 and a['selected']==100,(batches,a['reasons'])
    assert a['sources']=={'Vinted':[20]*3,'Facebook':[20]*3,'AliExpress':[20]*3,'eBay':[40]*3,'Other':[0]*3}
    assert len(json.loads((Path(td)/'search.json').read_text())['response']['data']['web'])==100
with tempfile.TemporaryDirectory() as td:
    def partial(query,limit):
        if 'facebook.com' in query:raise TimeoutError()
        return {'data':{'web':[] if 'vinted' in query else [rows[0]]}}
    a=m['run']({'product':'Intel i3-8100'},partial,{},Path(td),review)['audit']
    assert a['errors']==['Facebook'] and a['sources']['eBay']==[2,1,1] and a['sources']['Vinted']==[0]*3
assert m['check_v100']([{'title':'V100 PCIe 16GB'},{'title':'V100 SXM2 16GB'}])
with tempfile.TemporaryDirectory() as td:
    item={'product':'NVIDIA Tesla V100'}
    assert 'v100-ai' in m['searches'](item)[2][1]
    def fb(query,limit):
        titles=['2 x NVIDIA Tesla P100 16GB PCIe','NVIDIA Tesla K80','2 x Tesla V100 PCIe 16GB','Tesla V100 PCIe 16GB','NVIDIA V100 workstation PCIe 16GB']
        return {'data':{'web':[dict(title=t,url='https://www.facebook.com/marketplace/item/'+str(i),description='East Sussex £300') for i,t in enumerate(titles)] if 'facebook.com' in query else []}}
    r=m['run'](item,fb,{},Path(td),review)
    assert r['audit']['sources']['Facebook']==[5,1,1],r
    assert r['listings'][0]['title']=='Tesla V100 PCIe 16GB'
def mixed(query,limit):
    titles=['NVIDIA Tesla V100 32GB HBM2 PCIe 3.0 AI Graphics Card','NVIDIA Tesla V100 - PCIe-x16 16GB HBM2 GPU Accelerator','NVIDIA Tesla V100 32GB HBM2 SXM3 GPU CUDA Computing Accelerator Card','NVIDIA Tesla V100 12GB HBM2 PCI-E GPU CUDA Card mining Card 16GB Neutered 4GB','Tesla V100 PCIe 16GB SXM2']
    return {'data':{'web':[dict(row(i,'£200'),title=t) for i,t in enumerate(titles)] if limit==40 else []}}
def approve(c,i,o):
    assert len({v[0]['variant'] for v in o.values()})==1
    return [v[0] for v in o.values()]
for product,n in [('Tesla V100',3),('Tesla V100 PCIe',2),('Tesla V100 16GB PCIe',1)]:
    with tempfile.TemporaryDirectory() as td:
        r=m['run']({'product':product},mixed,{},Path(td),approve)
        assert len(r['listings'])==n,r
with tempfile.TemporaryDirectory() as td:
    r=m['run']({'product':'Tesla V100'},mixed,{},Path(td),lambda *args:[])
    assert not r['listings'] and r['audit']['rows'][0]['reason']=='Not selected by model'
