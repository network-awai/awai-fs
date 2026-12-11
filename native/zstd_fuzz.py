#!/usr/bin/env python3
"""AWAI-4411: the program's Zstandard beside the reference library, on made-up data.

  LIBZSTD=/path/to/libzstd.dylib native/zstd_fuzz.py CASES SEED AWAIFS

Each writes, the other reads. Damaged frames must end in a refusal or in some output, never in a crash."""
import ctypes,os,random,tempfile,subprocess,sys,collections
z=ctypes.CDLL(os.environ['LIBZSTD'])
for f in ('ZSTD_compress','ZSTD_decompress'): getattr(z,f).restype=ctypes.c_size_t
def comp(b,l):
    o=ctypes.create_string_buffer(len(b)+70000); n=z.ZSTD_compress(o,ctypes.c_size_t(len(o)),b,ctypes.c_size_t(len(b)),l); return o.raw[:n]
def dec(b,n):
    o=ctypes.create_string_buffer(n+1); k=z.ZSTD_decompress(o,ctypes.c_size_t(n),b,ctypes.c_size_t(len(b))); return o.raw[:k] if k<=n else None
F=os.path.join(tempfile.mkdtemp(),'case')
r=random.Random(int(sys.argv[2]))
W=[bytes(r.choices(b'abcdefghijklmnopqrstuvwxyz',k=r.randrange(2,12))) for _ in range(3000)]
def gen():
    n=r.choice([r.randrange(1,200),r.randrange(1,9000),r.randrange(1,70000),r.randrange(1,262105),262104,131072,131073,131071])
    k=r.randrange(9); o=b''
    if k==0: o=b' '.join(r.choices(W[:r.choice([5,100,3000])],k=n//3+2))
    elif k==1: o=bytes(r.choices(range(r.randrange(1,257)),k=n))
    elif k==2: p=r.randbytes(r.randrange(1,40)); o=p*(n//len(p)+1)
    elif k==3:
        b=bytearray(r.randbytes(50))
        while len(b)<n:
            if r.random()<.5: b+=r.randbytes(r.choice([0,1,3,8,15,16,17,40,49,300,5000]))
            else:
                off=r.randrange(1,min(len(b),r.choice([9,17,2000,300000]))+1); m=r.choice([3,4,5,7,8,20,47,48,49,130,131,132,600,70000]); s=len(b)-off
                for i in range(min(m,n)): b.append(b[s+i])
        o=bytes(b)
    elif k==4: o=bytes(min(255,int(r.expovariate(.1))) for _ in range(n))
    elif k==5: o=b''.join(b'%d,%d,%s\n'%(i,r.randrange(1000),r.choice(W)) for i in range(n//12+1))
    elif k==6: o=bytes(n)
    elif k==7: o=b''.join(i.to_bytes(4,'little')+r.randbytes(1) for i in range(n//5+1))
    else: o=r.randbytes(n)
    return o[:n]
def run(m,b,*c):
    open(F,'wb').write(b); return subprocess.run([sys.argv[3],'zstd-test',F,m],capture_output=True)
size=[0,0]; bad=0; C=collections.Counter()
for i in range(int(sys.argv[1])):
    d=gen(); p=run('c',d)
    if p.returncode or dec(p.stdout,len(d))!=d: bad+=1; print('ENC',i,len(d),p.returncode,p.stderr[:80]); open(F+'.enc%d'%i,'wb').write(d)
    size[0]+=len(p.stdout); size[1]+=len(comp(d,3)); ours=p.stdout
    for l in (1,3,r.choice([-5,6,12,19,22])):
        c=comp(d,l); p=run('d',c)
        if p.stdout!=d: bad+=1; print('DEC',i,l,len(d),p.returncode,p.stderr[:80])
    q=bytearray(r.choice([ours,c]))
    for _ in range(r.randrange(1,4)): q[r.randrange(4,len(q))]=r.randrange(256)
    p=run('d',bytes(q)); C[p.returncode]+=1
    if p.returncode not in (0,1): print('damaged input',i,p.returncode); open(F+'.dmg%d'%i,'wb').write(q)
print('bad',bad,'sizes ours/zstd3',size,'damaged exits',dict(C))
