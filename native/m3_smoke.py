#!/usr/bin/env python3
import json, os, random, shutil, signal, socket, subprocess, sys, tempfile, time
B = os.path.abspath(sys.argv[1]); W = os.path.realpath(sys.argv[2])
NODE = "/opt/homebrew/opt/node@24/bin/node"
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MS = os.path.join(REPO, "native", "mount.mts")
os.makedirs(W, exist_ok=False)
SD = tempfile.mkdtemp(prefix="m3sm-")
KEY = os.path.join(W, "key")
open(KEY, "wb").write(random.Random(7).randbytes(32))
active=[]; bad=0; done=0
def check(what, ok, *more):
    global bad, done
    done+=1
    print(("ok " if ok else "BAD ")+what, flush=True)
    if not ok:
        bad+=1; print("  ", *[str(m)[:400] for m in more], flush=True)
def run_awaifs(*a): return subprocess.run([B,*a], capture_output=True, stdin=subprocess.DEVNULL)
def write_fsync(p, d):
    fd=os.open(p, os.O_CREAT|os.O_WRONLY|os.O_TRUNC, 0o644)
    try:
        mv=memoryview(d); off=0
        while off<len(mv): off+=os.write(fd, mv[off:])
        os.fsync(fd)
    finally: os.close(fd)
def force_umount(m):
    if not os.path.exists(m): return
    r=subprocess.run(["/sbin/umount",m],capture_output=True,text=True,timeout=8)
    if r.returncode!=0: subprocess.run(["/sbin/umount","-f",m],capture_output=True,text=True,timeout=10)
class M:
    def __init__(self, drv, mnt, name, extra=None):
        self.drv=drv; self.mnt=mnt; self.name=name; self.extra=extra or []
        self.fsock=os.path.join(SD,name+"-fs.sock"); self.ssock=os.path.join(SD,name+"-sv.sock")
        self.stage=os.path.join(W,"stage-"+name); self.proc=None; self.info=None
    def start(self):
        cmd=[NODE,MS,B,self.drv,KEY,self.mnt,"--fsmonitor-socket",self.fsock,"--serve-socket",self.ssock,"--staging-dir",self.stage,*self.extra]
        self.proc=subprocess.Popen(cmd,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        line=self.proc.stdout.readline()
        if not line: raise RuntimeError(self.name+": "+(self.proc.stderr.read() or ""))
        self.info=json.loads(line); active.append(self.mnt); return self.info
    def stop(self):
        if self.proc is not None:
            try: self.proc.send_signal(signal.SIGTERM); self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired: force_umount(self.mnt); self.proc.kill(); self.proc.wait(timeout=5)
            self.proc=None
        force_umount(self.mnt)
        if self.mnt in active: active.remove(self.mnt)
def qsearch(ssock, kind, needle):
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as c:
            c.connect(ssock); c.sendall((kind+"\0"+needle+"\0").encode()); c.shutdown(socket.SHUT_WR)
            out=b""
            while True:
                ch=c.recv(65536)
                if not ch: break
                out+=ch
            return out.decode().splitlines()
    except OSError as e: return None
try:
    base_drv=os.path.join(W,"base"); base_mnt=os.path.join(W,"mnt-base")
    bm=M(base_drv,base_mnt,"base"); bm.start()
    try:
        os.makedirs(base_mnt+"/src",exist_ok=True)
        write_fsync(base_mnt+"/src/keep.txt", b"l1-keep-content-marker\n")
        write_fsync(base_mnt+"/src/editme.txt", b"l1-original-editme\n")
        write_fsync(base_mnt+"/src/gone.txt", b"l1-gone-content\n")
        os.symlink("keep.txt", base_mnt+"/src/link-keep")
    finally: bm.stop()
    dep=os.path.join(W,"dep"); os.makedirs(dep+"/.pnpm/p/node_modules/p",exist_ok=True)
    write_fsync(dep+"/.pnpm/p/node_modules/p/cli.js", b"dep-cas-cli-marker\n")
    write_fsync(dep+"/shared.txt", b"l2-shared-marker\n")
    objs=os.path.join(W,"objs","objects"); os.makedirs(objs+"/ab",exist_ok=True)
    write_fsync(objs+"/ab/cdef", b"l0-object-marker\n")
    drv=os.path.join(W,"wt1"); mnt=os.path.join(W,"mnt-wt1"); search=os.path.join(SD,"wt1-search.sock")
    wt=M(drv,mnt,"wt1",["--scratch-dir",os.path.join(W,"scr1"),"--base-drive",base_drv,"--base-key",KEY,"--dep-cas-dir",dep,"--git-objects-dir",objs,"--search-socket",search])
    wt.start()
    try:
        check("ready layered", wt.info.get("layered") is True, wt.info)
        check("L1 keep", open(mnt+"/src/keep.txt","rb").read()==b"l1-keep-content-marker\n")
        check("L1 dir", os.path.isdir(mnt+"/src"))
        check("L1 symlink", os.readlink(mnt+"/src/link-keep")=="keep.txt")
        check("L2 shared", open(mnt+"/shared.txt","rb").read()==b"l2-shared-marker\n")
        check("L2 nested", open(mnt+"/.pnpm/p/node_modules/p/cli.js","rb").read().startswith(b"dep-cas-cli-marker"))
        check("L0 object", open(mnt+"/ab/cdef","rb").read()==b"l0-object-marker\n")
        ino0=os.stat(mnt+"/src/editme.txt").st_ino
        write_fsync(mnt+"/src/editme.txt", b"l3-copyup-new-content\n")
        ino1=os.stat(mnt+"/src/editme.txt").st_ino
        check("copyup inode stable", ino0==ino1 and ino0!=0, hex(ino0), hex(ino1))
        check("copyup content", open(mnt+"/src/editme.txt","rb").read()==b"l3-copyup-new-content\n")
        os.unlink(mnt+"/src/gone.txt")
        check("whiteout hides", not os.path.lexists(mnt+"/src/gone.txt"))
        check("whiteout readdir", "gone.txt" not in os.listdir(mnt+"/src"))
        write_fsync(mnt+"/src/newfile.txt", b"l3-new-file-marker\n")
        time.sleep(0.3)
        hk=qsearch(search,"grep","l1-keep-content-marker"); check("search L1", hk is not None and "src/keep.txt" in hk, hk)
        ho=qsearch(search,"grep","l1-original-editme"); check("search old gone", ho is not None and "src/editme.txt" not in ho, ho)
        hn=qsearch(search,"grep","l3-copyup-new-content"); check("search copyup", hn is not None and "src/editme.txt" in hn, hn)
        hf=qsearch(search,"grep","l3-new-file-marker"); check("search new", hf is not None and "src/newfile.txt" in hf, hf)
        hg=qsearch(search,"grep","l1-gone-content"); check("search whiteout gone", hg is not None and "src/gone.txt" not in hg, hg)
        rg=subprocess.run(["rg","-l","-F","l1-keep-content-marker",mnt],capture_output=True,text=True)
        rgp=sorted(x[len(mnt)+1:] for x in rg.stdout.splitlines() if x.strip())
        check("search equals rg", hk is not None and sorted(hk)==rgp, hk, rgp)
        # stats
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as c:
                c.connect(search); c.sendall(b"stats\0\0"); c.shutdown(socket.SHUT_WR); st=c.recv(65536).decode()
        except OSError: st=""
        check("stats", "sharedEntries" in st, st)
    finally: wt.stop()
    # WT2 isolation
    drv2=os.path.join(W,"wt2"); mnt2=os.path.join(W,"mnt-wt2")
    wt2=M(drv2,mnt2,"wt2",["--scratch-dir",os.path.join(W,"scr2"),"--base-drive",base_drv,"--base-key",KEY,"--dep-cas-dir",dep,"--git-objects-dir",objs])
    wt2.start()
    try:
        check("wt2 original", open(mnt2+"/src/editme.txt","rb").read()==b"l1-original-editme\n")
        check("wt2 gone visible", open(mnt2+"/src/gone.txt","rb").read()==b"l1-gone-content\n")
        check("wt2 no newfile", not os.path.lexists(mnt2+"/src/newfile.txt"))
    finally: wt2.stop()
    # remount WT1: copyup + whiteout persist, recreate
    wt1b=M(drv,mnt,"wt1b",["--scratch-dir",os.path.join(W,"scr1"),"--base-drive",base_drv,"--base-key",KEY,"--dep-cas-dir",dep,"--git-objects-dir",objs])
    wt1b.start()
    try:
        check("remount copyup", open(mnt+"/src/editme.txt","rb").read()==b"l3-copyup-new-content\n")
        check("remount whiteout", not os.path.lexists(mnt+"/src/gone.txt"), os.listdir(mnt+"/src"))
        write_fsync(mnt+"/src/gone.txt", b"l3-recreated-gone\n")
        check("recreate", open(mnt+"/src/gone.txt","rb").read()==b"l3-recreated-gone\n")
    finally: wt1b.stop()
    wt1c=M(drv,mnt,"wt1c",["--scratch-dir",os.path.join(W,"scr1"),"--base-drive",base_drv,"--base-key",KEY,"--dep-cas-dir",dep,"--git-objects-dir",objs])
    wt1c.start()
    try: check("recreate persists", open(mnt+"/src/gone.txt","rb").read()==b"l3-recreated-gone\n")
    finally: wt1c.stop()
    # ctl fork
    fork_drv=os.path.join(W,"forkwt"); fork_scr=os.path.join(W,"forkscr")
    t0=time.perf_counter()
    fr=subprocess.run([NODE,os.path.join(REPO,"native","worktree-ctl.mts"),"fork-worktree-mount","--execute","--rid","ri.ontology.awaifs.worktree-mount.m3-fork-test","--tier-policy-id","ri.ontology.awaifs.mount-tier-policy.default","--transport","nfsv3","--mount-path",os.path.join(W,"mnt-fork"),"--key-ref","keystore:m3-test","--key-fingerprint","sha256:m3test","--free-apfs-gib","80","--delta-drive",fork_drv,"--scratch-dir",fork_scr,"--awaifs-bin",B,"--key-path",KEY],capture_output=True,text=True)
    fms=(time.perf_counter()-t0)*1000
    check("ctl fork", fr.returncode==0 and os.path.exists(fork_drv), fr.stdout, fr.stderr, fms)
    for lab,ex in [("unpushed",["--unpushed-commits","1"]),("dirty",["--dirty-count","1"]),("lease",["--active-lease-count","1"])]:
        rr=subprocess.run([NODE,os.path.join(REPO,"native","worktree-ctl.mts"),"reap-worktree-mount","--validate-only","--rid","ri.ontology.awaifs.worktree-mount.m3-fork-test","--mount-path",mnt,"--unpushed-commits","0","--dirty-count","0","--active-lease-count","0",*ex],capture_output=True,text=True)
        check("reap refused "+lab, rr.returncode!=0, rr.stdout)
    rr=subprocess.run([NODE,os.path.join(REPO,"native","worktree-ctl.mts"),"reap-worktree-mount","--validate-only","--rid","ri.ontology.awaifs.worktree-mount.m3-fork-test","--mount-path",mnt,"--unpushed-commits","0","--dirty-count","0","--active-lease-count","0"],capture_output=True,text=True)
    check("reap ok", rr.returncode==0, rr.stdout)
finally:
    for m in list(active): force_umount(m)
    shutil.rmtree(W,ignore_errors=True); shutil.rmtree(SD,ignore_errors=True)
mout=subprocess.run(["mount"],capture_output=True,text=True).stdout
check("zero stale", "127.0.0.1" not in mout)
print(f"m3_smoke {done} checks, {bad} bad", flush=True)
sys.exit(1 if bad else 0)
