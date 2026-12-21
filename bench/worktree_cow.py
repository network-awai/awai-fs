#!/usr/bin/env python3
"""AWAI-4595 M3.5: dual-scale 10-worktree shared-hub benchmark (folder-format L3 delta default, one hub process, one shared FilterSlab).

  python3 bench/worktree_cow.py AWAIFS SSD_TMP_DIR OUT.jsonl

Builds one L1 base drive, one L2 dep CAS dir and one L0 objects dir on the
Extreme SSD, forks 10 L3 delta worktrees sharing them, mounts all 10 at
once, edits one file per worktree (copy-up), then measures fork latency,
total disk footprint versus 10 full copies, combined RSS, and shared
FilterSlab dedup plus search latency with 0 false negatives versus rg.
All temp data lives under the SSD_TMP_DIR argument; mounts are cleaned up.
"""
import json
import os
import random
import shutil
import signal
import socket
import statistics
import subprocess
import sys
import time

if len(sys.argv) < 4:
    sys.exit("usage: bench/worktree_cow.py AWAIFS SSD_TMP_DIR OUT.jsonl")

B = os.path.abspath(sys.argv[1])
W = os.path.realpath(sys.argv[2])
OUT = os.path.abspath(sys.argv[3])
NODE = shutil.which("node", path="/opt/homebrew/opt/node@24/bin:" + os.environ.get("PATH", "")) or "node"
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MOUNT_SCRIPT = os.path.join(REPO_ROOT, "native", "mount.mts")
HUB_SCRIPT = os.path.join(REPO_ROOT, "native", "mount-hub.mts")
CTL_SCRIPT = os.path.join(REPO_ROOT, "native", "worktree-ctl.mts")
N_WT = 10
FILES_PER_WT_BASE = 60

os.makedirs(W, exist_ok=False)
os.makedirs(os.path.dirname(OUT), exist_ok=True)
if os.path.exists(OUT):
    os.unlink(OUT)

rows = []
active_mounts = []
procs = []
rng = random.Random(4595)
KEY = os.path.join(W, "key")
open(KEY, "wb").write(rng.randbytes(32))


def note(section, what, value, unit, right=True, dataset='A', **extra):
    row = {"section": section, "what": what, "value": value, "unit": unit, "right": bool(right), "dataset": dataset, **extra}
    rows.append(row)
    with open(OUT, "a") as f:
        f.write(json.dumps(row) + "\n")
    return row


def run_awaifs(*args):
    return subprocess.run([B, *args], capture_output=True, stdin=subprocess.DEVNULL)


def write_fsync(path, data):
    # data: bytes; parent must exist
    fd = os.open(path, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o644)
    try:
        mv = memoryview(data)
        off = 0
        while off < len(mv):
            off += os.write(fd, mv[off:])
        os.fsync(fd)
    finally:
        os.close(fd)


def force_umount(mnt):
    if not os.path.exists(mnt):
        return
    r = subprocess.run(["/sbin/umount", mnt], capture_output=True, text=True, timeout=8)
    if r.returncode != 0:
        subprocess.run(["/sbin/umount", "-f", mnt], capture_output=True, text=True, timeout=10)


def dir_bytes(root):
    # Folder drives keep data under blocks/; count every regular file.
    total = 0
    if os.path.isfile(root):
        try:
            return os.path.getsize(root)
        except OSError:
            return 0
    for dp, dirs, fn in os.walk(root):
        dirs[:] = [d for d in dirs if not d.startswith(".") or d in (".pnpm",)]
        for f in fn:
            fp = os.path.join(dp, f)
            try:
                st = os.lstat(fp)
                if os.path.isfile(fp) and not os.path.islink(fp):
                    total += st.st_size
            except OSError:
                pass
    return total


def rss_kib(pid):
    try:
        out = subprocess.run(["ps", "-o", "rss=", "-p", str(pid)], capture_output=True, text=True, timeout=5).stdout.strip()
        return int(out) if out else 0
    except Exception:
        return 0


def query_search(ssock, needle):
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as c:
            c.connect(ssock)
            c.sendall(("grep\0" + needle + "\0").encode("utf8"))
            c.shutdown(socket.SHUT_WR)
            out = b""
            while True:
                chunk = c.recv(65536)
                if not chunk:
                    break
                out += chunk
            return out.decode("utf8").splitlines()
    except OSError:
        return None


def query_stats(ssock):
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as c:
            c.connect(ssock)
            c.sendall(b"stats\0\0")
            c.shutdown(socket.SHUT_WR)
            data = b""
            while True:
                chunk = c.recv(65536)
                if not chunk:
                    break
                data += chunk
            return json.loads(data.decode("utf8"))
    except Exception:
        return None


class LayeredMount:
    def __init__(self, idx, delta, mnt):
        self.idx = idx
        self.delta = delta
        self.mnt = mnt
        self.fsock = os.path.join(W, f"wt{idx}-fsmon.sock")
        self.ssock = os.path.join(W, f"wt{idx}-serve.sock")
        self.search = os.path.join(W, f"wt{idx}-search.sock")
        self.stage = os.path.join(W, f"stage-wt{idx}")
        self.scratch = os.path.join(W, f"scratch-wt{idx}")
        self.proc = None
        self.info = None

    def start(self, base_drv, dep_root, gitobjs):
        cmd = [NODE, MOUNT_SCRIPT, B, self.delta, KEY, self.mnt,
               "--fsmonitor-socket", self.fsock, "--serve-socket", self.ssock,
               "--staging-dir", self.stage, "--scratch-dir", self.scratch,
               "--base-drive", base_drv, "--base-key", KEY,
               "--dep-cas-dir", dep_root, "--git-objects-dir", gitobjs,
               "--search-socket", self.search, "--cache-mib", "128"]
        self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        procs.append(self.proc)
        line = self.proc.stdout.readline()
        if not line:
            err = self.proc.stderr.read()
            raise RuntimeError(f"mount wt{self.idx} failed: {err}")
        self.info = json.loads(line)
        active_mounts.append(self.mnt)
        return self.info

    def stop(self):
        if self.proc is not None:
            try:
                self.proc.send_signal(signal.SIGTERM)
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                force_umount(self.mnt)
                self.proc.kill()
                self.proc.wait(timeout=5)
            self.proc = None
        force_umount(self.mnt)
        if self.mnt in active_mounts:
            active_mounts.remove(self.mnt)


def hub_req(sock, req, timeout=120):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as c:
        c.settimeout(timeout)
        c.connect(sock)
        c.sendall((json.dumps(req) + chr(10)).encode())
        out = b""
        while True:
            d = c.recv(65536)
            if not d:
                break
            out += d
            if out.endswith(bytes([10])):
                break
    return json.loads(out.decode().strip())


def subtree_rss_kib(pid):
    total = rss_kib(pid)
    seen = set()
    try:
        stack = [int(x) for x in subprocess.run(["pgrep", "-P", str(pid)], capture_output=True, text=True, timeout=5).stdout.split() if x.strip().isdigit()]
    except Exception:
        stack = []
    while stack:
        c = stack.pop()
        if c in seen:
            continue
        seen.add(c)
        total += rss_kib(c)
        try:
            stack.extend([int(x) for x in subprocess.run(["pgrep", "-P", str(c)], capture_output=True, text=True, timeout=5).stdout.split() if x.strip().isdigit()])
        except Exception:
            pass
    return total


def run_dataset(tag, base_files, dep_files, git_files, edits_per_wt):
    base_drv = os.path.join(W, "base-" + tag)
    os.makedirs(base_drv + "/blocks", exist_ok=True)
    ops = b""
    for rel, body in base_files:
        srcf = os.path.join(W, "seed-" + str(rng.randrange(10**9)))
        open(srcf, "wb").write(body)
        ops += b"A" + rel.encode() + bytes([0]) + srcf.encode() + bytes([0]) + b"1700000000" + bytes([0]) + b"420" + bytes([0])
    ops_path = os.path.join(W, "ops-" + tag)
    open(ops_path, "wb").write(ops)
    r0 = run_awaifs("save", base_drv, KEY, ops_path, "1")
    if r0.returncode != 0:
        raise RuntimeError("save failed " + tag + ": " + r0.stderr.decode("utf8", "replace")[:300])
    dep_root = os.path.join(W, "depcas-" + tag)
    os.makedirs(dep_root, exist_ok=True)
    for rel, body in dep_files:
        pp = os.path.join(dep_root, rel)
        os.makedirs(os.path.dirname(pp), exist_ok=True)
        write_fsync(pp, body)
    gitobjs = os.path.join(W, "gitobjs-" + tag)
    os.makedirs(gitobjs, exist_ok=True)
    for rel, body in git_files:
        pp = os.path.join(gitobjs, rel)
        os.makedirs(os.path.dirname(pp), exist_ok=True)
        write_fsync(pp, body)
    base_bytes = dir_bytes(base_drv)
    dep_bytes = dir_bytes(dep_root)
    git_bytes = dir_bytes(gitobjs)
    shared_bytes = base_bytes + dep_bytes + git_bytes
    note("dataset", "base_drive_bytes", base_bytes, "bytes", dataset=tag)
    note("dataset", "shared_bytes", shared_bytes, "bytes", dataset=tag)
    note("dataset", "shared_files", len(base_files) + len(dep_files) + len(git_files), "count", dataset=tag)
    hub_sock = os.path.join(W, "hub-" + tag + ".sock")
    slab = os.path.join(W, "shared-" + tag + ".slab")
    hub_root = os.path.join(W, "hubroot-" + tag)
    os.makedirs(hub_root, exist_ok=True)
    hub = subprocess.Popen([NODE, HUB_SCRIPT, B, KEY, "--base-drive", base_drv, "--base-key", KEY, "--slab-file", slab, "--hub-socket", hub_sock, "--hub-root", hub_root, "--dep-cas-dir", dep_root, "--git-objects-dir", gitobjs, "--cache-mib", "128"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    procs.append(hub)
    ready_line = hub.stdout.readline()
    if not ready_line:
        raise RuntimeError("hub start failed " + tag + ": " + (hub.stderr.read() or ""))
    note("hub", "ready", ready_line.strip()[:300], "json", True, dataset=tag)
    rid = "ri.ontology.awaifs.worktree-mount.bench-" + tag.lower()
    tier = "ri.ontology.awaifs.mount-tier-policy.default"
    fork_lat = []
    deltas = []
    attach_lat = []
    mounts = []
    try:
        for i in range(N_WT):
            delta = os.path.join(W, "delta-" + tag + "-wt" + str(i))
            mnt = os.path.join(W, "mnt-" + tag + "-wt" + str(i))
            scratch = os.path.join(W, "scratch-" + tag + "-wt" + str(i))
            t0 = time.perf_counter()
            rr = subprocess.run([NODE, CTL_SCRIPT, "fork-worktree-mount", "--execute", "--rid", rid, "--tier-policy-id", tier, "--transport", "nfsv3", "--mount-path", mnt, "--key-ref", "keystore:bench", "--key-fingerprint", "sha256:bench", "--free-apfs-gib", "80", "--delta-drive", delta, "--scratch-dir", scratch, "--awaifs-bin", B, "--key-path", KEY], capture_output=True, text=True, timeout=60)
            ms = round((time.perf_counter() - t0) * 1000.0, 3)
            fork_lat.append(ms)
            fmt = None
            internal_ms = None
            try:
                jj = json.loads(rr.stdout.strip().splitlines()[-1])
                fmt = jj.get("deltaFormat")
                internal_ms = jj.get("latencyMs")
            except Exception:
                pass
            note("fork", "wt" + str(i) + "_fork", ms, "ms", rr.returncode == 0 and os.path.exists(delta), dataset=tag, deltaFormat=fmt, internal_ms=internal_ms)
            deltas.append(delta)
        note("fork", "fork_median_ms", round(statistics.median(fork_lat), 3), "ms", dataset=tag)
        note("fork", "fork_p95_ms", sorted(fork_lat)[max(0, int(len(fork_lat) * 0.95) - 1)], "ms", dataset=tag)
        note("fork", "fork_target_100ms", all(x < 100 for x in fork_lat), "bool", dataset=tag)
        for i in range(N_WT):
            mnt = os.path.join(W, "mnt-" + tag + "-wt" + str(i))
            ssock = os.path.join(W, "search-" + tag + "-wt" + str(i) + ".sock")
            t0 = time.perf_counter()
            rep = hub_req(hub_sock, {"action": "attach-worktree", "mountPath": mnt, "deltaDrive": deltas[i], "searchSocket": ssock})
            ms = round((time.perf_counter() - t0) * 1000.0, 3)
            attach_lat.append(ms)
            note("attach", "wt" + str(i) + "_attach", ms, "ms", rep.get("ok") is True, dataset=tag, error=rep.get("error"))
            mounts.append((mnt, deltas[i], ssock))
        note("attach", "attach_median_ms", round(statistics.median(attach_lat), 3), "ms", dataset=tag)
        note("attach", "attach_p95_ms", sorted(attach_lat)[max(0, int(len(attach_lat) * 0.95) - 1)], "ms", dataset=tag)
        note("rss", "hub_subtree_rss_clean_kib", subtree_rss_kib(hub.pid), "KiB", dataset=tag, hub_pid=hub.pid)
        note("rss", "hub_process_rss_clean_kib", rss_kib(hub.pid), "KiB", dataset=tag)
        stc = hub_req(hub_sock, {"action": "stats"})
        note("filterslab", "hub_stats_clean", stc.get("stats"), "json", stc.get("ok") is True, dataset=tag)
        for i, (mnt, delta, ssock) in enumerate(mounts):
            for k in range(edits_per_wt):
                rel = base_files[(i * edits_per_wt + k) % len(base_files)][0]
                write_fsync(mnt + "/" + rel, (("wt" + str(i) + "-copyup-" + tag + "-marker-" + str(k) + chr(10)) * 12).encode())
            write_fsync(mnt + "/wt" + str(i) + "-new-" + tag + ".txt", ("wt" + str(i) + "-new-file-" + tag + "-marker" + chr(10)).encode())
            gone = base_files[(i * 3 + 1) % len(base_files)][0]
            try:
                os.unlink(mnt + "/" + gone)
            except OSError:
                pass
        time.sleep(1.0)
        note("rss", "hub_subtree_rss_after_edits_kib", subtree_rss_kib(hub.pid), "KiB", dataset=tag, hub_pid=hub.pid)
        note("rss", "hub_process_rss_after_edits_kib", rss_kib(hub.pid), "KiB", dataset=tag)
        delta_bytes = [dir_bytes(d) for d in deltas]
        scratch_total = sum(dir_bytes(os.path.join(W, "scratch-" + tag + "-wt" + str(i))) for i in range(N_WT))
        cow_total = shared_bytes + sum(delta_bytes) + scratch_total
        full_total = shared_bytes * N_WT
        note("disk", "sum_delta_bytes", sum(delta_bytes), "bytes", dataset=tag)
        note("disk", "scratch_bytes", scratch_total, "bytes", dataset=tag)
        note("disk", "cow_total_bytes", cow_total, "bytes", dataset=tag)
        note("disk", "full_copies_total_bytes", full_total, "bytes", dataset=tag)
        note("disk", "cow_vs_full_ratio", round(cow_total / full_total, 6) if full_total else 0, "ratio", dataset=tag)
        for i, db in enumerate(delta_bytes):
            note("disk", "wt" + str(i) + "_delta_bytes", db, "bytes", dataset=tag)
        sta = hub_req(hub_sock, {"action": "stats"})
        note("filterslab", "hub_stats_after_edits", sta.get("stats"), "json", sta.get("ok") is True, dataset=tag)
        for idx in (0, 5, 9):
            mnt, delta, ssock = mounts[idx]
            st0 = query_stats(ssock)
            note("filterslab", "wt" + str(idx) + "_stats", st0, "json", st0 is not None, dataset=tag)
            needles = ["wt" + str(idx) + "-copyup-" + tag + "-marker-0", "wt" + str(idx) + "-new-file-" + tag + "-marker", base_files[7][1].decode("utf8", "replace").splitlines()[0][:28].strip() if len(base_files) > 7 else "base-file-0-shared-marker"]
            for needle in needles:
                needle = needle.strip()
                if not needle:
                    continue
                t0 = time.perf_counter()
                hits = query_search(ssock, needle)
                msq = round((time.perf_counter() - t0) * 1000.0, 3)
                rg = subprocess.run(["rg", "-l", "-F", needle, mnt], capture_output=True, text=True, timeout=90)
                rg_hits = sorted(p[len(mnt) + 1:] for p in rg.stdout.splitlines() if p.strip())
                eq = hits is not None and sorted(hits) == rg_hits
                fn = (len(rg_hits) - sum(1 for h in rg_hits if hits and h in hits)) if hits is not None else None
                note("search", "wt" + str(idx) + "_" + needle[:20], msq, "ms", eq and fn == 0, dataset=tag, needle=needle, hits=hits, rg=rg_hits, false_negatives=fn)
        try:
            c0 = open(mounts[0][0] + "/" + base_files[0][0], "rb").read()
            ok_iso = c0.startswith(("wt0-copyup-" + tag).encode())
            note("isolation", "wt0_copyup_present", ok_iso, "bool", ok_iso, dataset=tag)
        except OSError as e:
            note("isolation", "error", str(e), "error", False, dataset=tag)
        for mnt, delta, ssock in mounts:
            rep = hub_req(hub_sock, {"action": "detach-worktree", "mountPath": mnt})
            note("detach", "detach_" + os.path.basename(mnt), rep.get("ok"), "bool", rep.get("ok") is True, dataset=tag)
    finally:
        for mnt, delta, ssock in mounts:
            force_umount(mnt)
        try:
            hub.send_signal(signal.SIGTERM)
            hub.wait(timeout=15)
        except Exception:
            try:
                hub.kill()
                hub.wait(timeout=5)
            except Exception:
                pass
    delta_after = [dir_bytes(d) for d in deltas]
    note("disk", "sum_delta_bytes_after_stop", sum(delta_after), "bytes", dataset=tag)
    note("disk", "cow_vs_full_ratio_after_stop", round((shared_bytes + sum(delta_after)) / (shared_bytes * N_WT), 6) if shared_bytes else 0, "ratio", dataset=tag)


try:
    load1 = os.getloadavg()
    note("host", "loadavg_start", [round(x, 2) for x in load1], "load")
    files_a = [("d" + str(i % 5) + "/f" + format(i, "03d") + ".txt", (("base-file-" + str(i) + "-shared-marker" + chr(10)) * 20).encode()) for i in range(60)]
    dep_a = [(".pnpm/pkg@1/node_modules/pkg/cli.js", b"dep-cas-benchmark-marker" + bytes([10]) * 10)] + [("dep" + str(i) + ".txt", (("dep-file-" + str(i) + "-marker" + chr(10)) * 10).encode()) for i in range(10)]
    git_a = [("ab/cdef", b"l0-object-benchmark" + bytes([10]))]
    run_dataset("A", files_a, dep_a, git_a, 1)
    files_b = [("src/mod" + str(i // 40) + "/file" + format(i, "03d") + ".ts", (("repo-file-" + str(i) + "-shared-dep-marker " + ("repeated-import-line; " * 40) + chr(10)) * 24).encode()) for i in range(320)]
    dep_b = [("node_modules/pkg" + str(i % 12) + "/index-" + str(i) + ".js", (("dep-module-" + str(i % 12) + " repeated-dependency-body; ") * 30 + chr(10)).encode()) for i in range(180)] + [(".pnpm/store" + str(i % 4) + "/blob-" + str(i) + ".dat", (("pnpm-store-blob-" + str(i % 4) + " shared; ") * 60).encode()) for i in range(40)]
    git_b = [(format(i % 16, "02x") + "/obj" + str(i), (("git-object-" + str(i) + " payload; ") * 20).encode()) for i in range(60)]
    run_dataset("B", files_b, dep_b, git_b, 4)
    m_out = subprocess.run(["mount"], capture_output=True, text=True).stdout
    stale = [ln for ln in m_out.splitlines() if "127.0.0.1" in ln]
    note("cleanup", "stale_mounts", len(stale), "count", len(stale) == 0, lines=stale[:5])
    load2 = os.getloadavg()
    note("host", "loadavg_end", [round(x, 2) for x in load2], "load")
finally:
    for proc in procs:
        if proc.poll() is None:
            try:
                proc.kill()
                proc.wait(timeout=5)
            except Exception:
                pass
    shutil.rmtree(W, ignore_errors=True)
print("worktree_cow: " + str(len(rows)) + " rows -> " + OUT)
