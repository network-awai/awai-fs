#!/usr/bin/env python3
"""AWAI-4402 (F6): how much background saving slows `git status` and a build in the same folder. Not File Provider.
Run at the repository root, after copying a git project with 10,000 files d<i%100>/f<i> to .agent-output/proj."""
import subprocess,time,os,threading,statistics as st,random,shutil,json
P='.agent-output/proj'; D=subprocess.DEVNULL
def go(c): t=time.monotonic(); subprocess.run(c,cwd=P,stdout=D,stderr=D,check=True); return time.monotonic()-t
on=threading.Event(); stop=False; saves=0
def saver():
    global saves
    while not stop:
        if on.is_set():
            # real work to save each time: 20 files changed
            for i in random.sample(range(10000),20): open(f'{P}/d{i%100}/f{i}','wb').write(os.urandom(4096))
            subprocess.run(['node','.agent-output/compiled/graph.cjs','save-dir','.agent-output/st',P+'/'+'.'],stdout=D,stderr=D); saves+=1; time.sleep(5)
        else: time.sleep(.1)
threading.Thread(target=saver,daemon=True).start()
res={'git':{0:[],1:[]},'build':{0:[],1:[]}}
go(['git','status']); go(['node','bench/compile.mts'])
for r in range(8):
    for s in random.sample([0,1],2):
        on.set() if s else on.clear(); time.sleep(6)
        for _ in range(8): res['git'][s].append(go(['git','status'])); time.sleep(.3)
        res['build'][s].append(go(['node','bench/compile.mts']))
stop=True
for k in res: 
    a,b=(st.median(res[k][i]) for i in (0,1)); print(k,round(a,3),round(b,3),'overhead %',round((b/a-1)*100,1),'spread',[round(min(res[k][0]),3),round(max(res[k][0]),3)])
print('saves',saves,os.getloadavg())
json.dump(res,open('.agent-output/over.json','w'))
