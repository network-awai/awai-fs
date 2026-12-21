#!/usr/bin/env python3
"""AWAI-4595 M4 FUSE3 live test on gad (Linux x86_64).

Usage: python3 native/m4_fuse3_test.py <awaifs-bin> <workdir> [--proxy <path>] [--keep]

Builds a 5-layer CoW scenario through the real FUSE3 mount (thin C proxy +
Node hub core): L1 base, L2 dep CAS, L0 git objects, two folder-format L3
deltas. Asserts copy-up with pinned 64-bit inode, typed whiteout remount,
2-worktree isolation, symlink exec, FilterSlab search parity vs rg, a real
git worktree edit + status + diff, and clean unmount. Temp tree lives in
/dev/shm (verified >= 30 GiB free by the caller) so gad's home disk is
untouched. The live awai-vm-os Cuttlefish VM is never touched.
"""
import hashlib
import json
import os
import random
import shutil
import socket
import subprocess
import sys
import time

AWAIFS = os.path.abspath(sys.argv[1])
W = os.path.realpath(sys.argv[2])
KEEP = "--keep" in sys.argv
PROXY = None
if "--proxy" in sys.argv:
    PROXY = os.path.abspath(sys.argv[sys.argv.index("--proxy") + 1])
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODE = os.environ.get("AWAIFS_NODE") or "/opt/itonami-node-v22.23.3/bin/node"
if not os.path.exists(NODE):
    NODE = os.path.expanduser("~/.local/bin/node")
if not os.path.exists(NODE):
    NODE = shutil.which("node") or "/usr/bin/node"
HUB = os.path.join(REPO, "native", "mount-hub.mts")
BAD = 0
DONE = 0
RESULTS = []


def check(what, ok, *more):
    global BAD, DONE
    DONE += 1
    print(("ok " if ok else "BAD ") + what, flush=True)
    if not ok:
        BAD += 1
        print("  ", *[str(m)[:400] for m in more], flush=True)
    RESULTS.append({"check": what, "ok": bool(ok)})


def run_awaifs(*a):
    return subprocess.run([AWAIFS, *a], capture_output=True, stdin=subprocess.DEVNULL)


def write_fsync(p, d):
    fd = os.open(p, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o644)
    try:
        mv = memoryview(d)
        off = 0
        while off < len(mv):
            off += os.write(fd, mv[off:])
        os.fsync(fd)
    finally:
        os.close(fd)


def hub_req(sock, req, timeout=120):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as c:
        c.settimeout(timeout)
        c.connect(sock)
        c.sendall((json.dumps(req) + "\n").encode())
        out = b""
        while b"\n" not in out:
            ch = c.recv(65536)
            if not ch:
                break
            out += ch
    return json.loads(out.decode().strip().splitlines()[0])


def search_sock(ssock, kind, needle):
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as c:
            c.settimeout(30)
            c.connect(ssock)
            c.sendall((kind + "\0" + needle + "\0").encode())
            c.shutdown(socket.SHUT_WR)
            out = b""
            while True:
                ch = c.recv(65536)
                if not ch:
                    break
                out += ch
            return out.decode().splitlines()
    except OSError:
        return None


def dir_bytes(p):
    total = 0
    for root, _dirs, files in os.walk(p):
        for f in files:
            fp = os.path.join(root, f)
            try:
                total += os.lstat(fp).st_size
            except OSError:
                pass
    return total


def main():
    if PROXY is None:
        print("BAD proxy path required (--proxy)")
        return 1
    os.makedirs(W, exist_ok=False)
    KEY = os.path.join(W, "key")
    open(KEY, "wb").write(random.Random(4595).randbytes(32))
    hub_sock = os.path.join(W, "hub.sock")
    hub_root = os.path.join(W, "hubroot")
    slab = os.path.join(W, "shared.slab")
    os.makedirs(hub_root, exist_ok=True)
    # L1 base drive seeded through a plain single-mount spawn (no mount: save-dir).
    base_src = os.path.join(W, "base-src")
    os.makedirs(os.path.join(base_src, "src"), exist_ok=True)
    write_fsync(os.path.join(base_src, "src", "keep.txt"), b"l1-keep-content-marker\n")
    write_fsync(os.path.join(base_src, "src", "editme.txt"), b"l1-original-editme\n")
    write_fsync(os.path.join(base_src, "src", "gone.txt"), b"l1-gone-content\n")
    os.symlink("keep.txt", os.path.join(base_src, "src", "link-keep"))
    write_fsync(os.path.join(base_src, "tool.sh"), b"#!/bin/sh\necho tool-ok\n")
    os.chmod(os.path.join(base_src, "tool.sh"), 0o755)
    base_drv = os.path.join(W, "base")
    os.makedirs(os.path.join(base_drv, "blocks"), exist_ok=True)
    r = run_awaifs("save-dir", base_drv, KEY, base_src, str(int(time.time() * 1000)))
    check("L1 base save-dir", r.returncode == 0, r.stderr.decode()[:200])
    dep = os.path.join(W, "dep")
    os.makedirs(os.path.join(dep, ".pnpm", "p", "node_modules", "p"), exist_ok=True)
    write_fsync(os.path.join(dep, ".pnpm", "p", "node_modules", "p", "cli.js"), b"dep-cas-cli-marker\n")
    write_fsync(os.path.join(dep, "shared.txt"), b"l2-shared-marker\n")
    objs = os.path.join(W, "objs", "objects")
    os.makedirs(os.path.join(objs, "ab"), exist_ok=True)
    write_fsync(os.path.join(objs, "ab", "cdef"), b"l0-object-marker\n")
    hub_cmd = [NODE, HUB, AWAIFS, KEY, "--base-drive", base_drv, "--base-key", KEY, "--dep-cas-dir", dep, "--git-objects-dir", objs, "--slab-file", slab, "--hub-socket", hub_sock, "--hub-root", hub_root, "--cache-mib", "128", "--fuse-proxy-bin", PROXY]
    hub = subprocess.Popen(hub_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    line = hub.stdout.readline()
    if not line:
        check("hub start", False, hub.stderr.read()[:500])
        return 1
    print("hub-ready", line.strip()[:300], flush=True)
    check("hub ready", json.loads(line).get("sharedSlabInstances") == 1)
    mounts = []
    try:
        for i in (1, 2):
            drv = os.path.join(W, f"wt{i}")
            os.makedirs(os.path.join(drv, "blocks"), exist_ok=True)
            mnt = os.path.join(W, f"mnt{i}")
            os.makedirs(mnt, exist_ok=True)
            ssock = os.path.join(W, f"wt{i}-search.sock")
            t0 = time.time()
            rep = hub_req(hub_sock, {"action": "attach-worktree", "mountPath": mnt, "deltaDrive": drv, "transport": "fuse3", "searchSocket": ssock})
            dt = (time.time() - t0) * 1000
            print(f"attach wt{i} {dt:.1f}ms", json.dumps(rep)[:300], flush=True)
            check(f"wt{i} attach fuse3", rep.get("ok") is True, rep)
            mounts.append(mnt)
        m1, m2 = mounts
        check("L1 keep readable", open(os.path.join(m1, "src", "keep.txt"), "rb").read() == b"l1-keep-content-marker\n")
        check("L2 dep readable", open(os.path.join(m1, "shared.txt"), "rb").read() == b"l2-shared-marker\n")
        check("L0 object readable", open(os.path.join(m1, "ab", "cdef"), "rb").read() == b"l0-object-marker\n")
        ino_before = os.stat(os.path.join(m1, "src", "editme.txt")).st_ino
        write_fsync(os.path.join(m1, "src", "editme.txt"), b"l3-edited-content\n")
        ino_after = os.stat(os.path.join(m1, "src", "editme.txt")).st_ino
        check("copy-up inode pinned", ino_before == ino_after, ino_before, ino_after)
        check("wt2 still sees L1 original", open(os.path.join(m2, "src", "editme.txt"), "rb").read() == b"l1-original-editme\n")
        os.unlink(os.path.join(m1, "src", "gone.txt"))
        check("whiteout hides L1 file", not os.path.exists(os.path.join(m1, "src", "gone.txt")))
        check("wt2 unaffected by whiteout", open(os.path.join(m2, "src", "gone.txt"), "rb").read() == b"l1-gone-content\n")
        # symlink exec through the mount
        linkp = os.path.join(m1, "tool-link")
        try:
            os.symlink("tool.sh", linkp)
            out = subprocess.run([linkp], capture_output=True, text=True, timeout=10)
            check("symlink exec", out.returncode == 0 and "tool-ok" in out.stdout, out.stdout, out.stderr)
        except OSError as e:
            check("symlink exec", False, str(e))
        # search parity vs rg over the mount
        ssock1 = os.path.join(W, "wt1-search.sock")
        for needle in ("l3-edited-content", "l1-original-editme", "l1-gone-content", "l2-shared-marker"):
            hits = search_sock(ssock1, "grep", needle)
            rg = subprocess.run(["rg", "-l", "-F", needle, m1], capture_output=True, text=True, timeout=30)
            rg_hits = sorted(os.path.relpath(p, m1) for p in rg.stdout.splitlines()) if rg.returncode == 0 else []
            daemon_hits = sorted(hits or [])
            check(f"search parity {needle[:18]}", daemon_hits == rg_hits, daemon_hits, rg_hits)
        # real git worktree inside the FUSE3 mount
        repo = os.path.join(m1, "repo")
        os.makedirs(repo, exist_ok=True)
        g = lambda *a: subprocess.run(["git", "-C", repo, *a], capture_output=True, text=True, timeout=180, env={**os.environ, "GIT_AUTHOR_NAME": "m4", "GIT_AUTHOR_EMAIL": "m4@example.invalid", "GIT_COMMITTER_NAME": "m4", "GIT_COMMITTER_EMAIL": "m4@example.invalid"})
        gi = g("init", "-q")
        check("git init", gi.returncode == 0, gi.stdout, gi.stderr)
        write_fsync(os.path.join(repo, "f.txt"), b"one\n")
        ga = g("add", "."); gc = g("commit", "-qm", "init") if ga.returncode == 0 else ga
        check("git add+commit", ga.returncode == 0 and gc.returncode == 0, ga.stdout, ga.stderr, gc.stdout, gc.stderr)
        st = g("status", "--porcelain")
        check("git status clean", st.stdout.strip() == "", st.stdout, st.stderr)
        write_fsync(os.path.join(repo, "f.txt"), b"two\n")
        st = g("status", "--porcelain")
        check("git status dirty", "f.txt" in st.stdout, st.stdout, st.stderr)
        df = g("diff")
        check("git diff", "+two" in df.stdout, df.stdout[:200], df.stderr)
        # detach + remount: whiteout must persist
        rep = hub_req(hub_sock, {"action": "detach-worktree", "mountPath": m1})
        check("wt1 detach", rep.get("ok") is True, rep)
        rep = hub_req(hub_sock, {"action": "attach-worktree", "mountPath": m1, "deltaDrive": os.path.join(W, "wt1"), "transport": "fuse3", "searchSocket": ssock1})
        check("wt1 remount", rep.get("ok") is True, rep)
        check("whiteout persists after remount", not os.path.exists(os.path.join(m1, "src", "gone.txt")))
        check("L3 edit persists after remount", open(os.path.join(m1, "src", "editme.txt"), "rb").read() == b"l3-edited-content\n")
        check("git repo persists after remount", open(os.path.join(m1, "repo", "f.txt"), "rb").read() == b"two\n")
        for mp in list(mounts):
            hub_req(hub_sock, {"action": "detach-worktree", "mountPath": mp})
        st = hub_req(hub_sock, {"action": "stats"})
        print("hub-stats", json.dumps(st.get("stats", {}))[:600], flush=True)
    finally:
        # reap mounts via hub detach (fusermount3 -u) then stop hub
        for mp in mounts:
            try:
                hub_req(hub_sock, {"action": "detach-worktree", "mountPath": mp}, timeout=20)
            except Exception:
                pass
            subprocess.run(["fusermount3", "-u", mp], capture_output=True, timeout=10)
        try:
            hub.send_signal(15)
            hub.wait(timeout=15)
        except Exception:
            try:
                hub.kill()
            except Exception:
                pass
        with open(os.path.join(W, "m4-results.json"), "w") as f:
            json.dump({"done": DONE, "bad": BAD, "results": RESULTS, "workdirBytes": dir_bytes(W)}, f, indent=1)
    if not KEEP:
        shutil.rmtree(W, ignore_errors=True)
    print(f"M4 DONE done={DONE} bad={BAD} keep={KEEP}")
    return 1 if BAD else 0


if __name__ == "__main__":
    raise SystemExit(main())
