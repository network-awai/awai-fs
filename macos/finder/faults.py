#!/usr/bin/env python3
"""AWAI-4402: what a registered Finder folder shows when things go wrong. Run at the repository root with no service
running, after the setup of bench/finder_overhead.py, with the drive, key and state in .agent-output/live.
It kills the service during reads, kills a save, and damages a copy of the drive. Nothing may ever read WRONG."""
import os,subprocess,time,random,signal,shutil,json,hashlib
from concurrent.futures import ThreadPoolExecutor
L='.agent-output/live'; P='.agent-output/proj/data'; F=os.path.expanduser('~/Library/CloudStorage/AwaiFSFinder-AwaiFStest'); A='.agent-output/finder/AwaiFSFinder.app/Contents/MacOS/AwaiFSFinder'
def serve(d):
    p=subprocess.Popen(['node','node_modules/nbb/cli.js','-cp','src','macos/finder/service.cljs',d,L+'/key',L+'/state'],stdout=subprocess.PIPE,text=True,start_new_session=True)
    assert 'serving' in p.stdout.readline(); return p
def waiting(): return [k for i in range(10000) for k in ['d%d/f%d'%(i%100,i)] if os.stat(F+'/'+k).st_flags & 0x40000000]
want=lambda k: open(P+'/'+k,'rb').read()
def read(k,t=15):
    try: r=subprocess.run(['cat',F+'/'+k],capture_output=True,timeout=t)
    except subprocess.TimeoutExpired: return 'no answer'
    if r.returncode: return 'error'
    return 'same' if r.stdout==want(k) else 'WRONG'
def tally(ks,t=15):
    s=time.time()
    with ThreadPoolExecutor(16) as e: r=list(e.map(lambda k:read(k,t),ks))
    return {x:r.count(x) for x in set(r)}, round(time.time()-s,1)
save=['node','.agent-output/compiled/graph.cjs','save-dir',L+'/drive',P]
p=serve(L+'/drive'); subprocess.run(save,check=True); subprocess.run([A,'refresh'],check=True); time.sleep(40)
w=waiting(); random.shuffle(w); have=[k for k in ('d7/f%d'%(i*100+7) for i in range(30)) if k not in w]
print('baseline',tally(w[:10]),'kept',tally(have),flush=True)
print('1 kill the service while reading')
with ThreadPoolExecutor(1) as e:
    f=e.submit(tally,w[10:170]); time.sleep(1.5); os.kill(p.pid,9); p.wait(); print('  during',f.result(),flush=True)
print('  stopped: new',tally(w[170:180]),'already there',tally(have),flush=True)
p=serve(L+'/drive'); time.sleep(3); print('  started again',tally(w[10:180],60),flush=True)
print('2 kill a save part way')
n0=len([x for x in os.listdir(L+'/drive') if x.startswith('head')]); old={}
for i in random.sample(range(10000),300):
    k='d%d/f%d'%(i%100,i); old[k]=want(k); open(P+'/'+k,'wb').write(os.urandom(4096))
s=subprocess.Popen(save); time.sleep(.35); s.kill(); s.wait(); n1=len([x for x in os.listdir(L+'/drive') if x.startswith('head')])
print('  heads',n0,n1); subprocess.run([A,'refresh']); time.sleep(15)
r={'old':0,'new':0,'other':0}
for k in list(old)[:40]:
    q=subprocess.run(['cat',F+'/'+k],capture_output=True,timeout=60); r['old' if q.stdout==old[k] else 'new' if q.stdout==want(k) else 'other']+=1
print('  Finder shows',r,flush=True)
subprocess.run(save,check=True); subprocess.run([A,'refresh']); time.sleep(45); print('  after a whole save',tally(list(old)[:40],60),flush=True)
print('3 damage the stored data')
os.kill(p.pid,9); p.wait(); shutil.copytree(L+'/drive',L+'/bad'); p=serve(L+'/bad'); w=waiting(); random.shuffle(w); print('  before',tally(w[:3],60),flush=True)
for b,_,fs in os.walk(L+'/bad/blocks'):
    for f in fs:
        x=os.path.join(b,f); os.chmod(x,0o600); d=bytearray(open(x,'rb').read())
        for i in range(100,len(d),512): d[i]^=1
        with open(x,'r+b') as h: h.write(d)
print('  damaged',tally(w[3:33]),flush=True)
os.kill(p.pid,9); p.wait(); p=serve(L+'/drive'); time.sleep(3); print('  good data again',tally(w[3:33],60),flush=True)
os.kill(p.pid,9)
