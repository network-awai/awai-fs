#!/usr/bin/env python3
"""AWAI-4595 M3: 10 concurrent layered CoW worktree benchmark.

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


def note(section, what, value, unit, right=True, **extra):
    row = {"section": section, "what": what, "value": value, "unit": unit, "right": bool(right), **extra}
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


try:
    load1 = os.getloadavg()
    note("host", "loadavg_start", [round(x, 2) for x in load1], "load")
    # ---- L1 base dataset ----
    base_drv = os.path.join(W, "base")
    base_mnt = os.path.join(W, "mnt-base")
    base_stage = os.path.join(W, "stage-base")
    base_fsock = os.path.join(W, "base-fsmon.sock")
    base_ssock = os.path.join(W, "base-serve.sock")
    proc = subprocess.Popen([NODE, MOUNT_SCRIPT, B, base_drv, KEY, base_mnt, "--fsmonitor-socket", base_fsock, "--serve-socket", base_ssock, "--staging-dir", base_stage], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    procs.append(proc)
    line = proc.stdout.readline()
    if not line:
        raise RuntimeError("base mount failed: " + (proc.stderr.read() or ""))
    active_mounts.append(base_mnt)
    try:
        for d in range(5):
            os.makedirs(base_mnt + f"/d{d}", exist_ok=True)
        for i in range(FILES_PER_WT_BASE):
            body = (f"base-file-{i}-shared-marker\n" * 20).encode()
            write_fsync(base_mnt + f"/d{i % 5}/f{i:03}.txt", body)
        os.symlink("f000.txt", base_mnt + "/d0/link0")
    finally:
        proc.send_signal(signal.SIGTERM)
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            force_umount(base_mnt)
            proc.kill()
            proc.wait(timeout=5)
        force_umount(base_mnt)
        if base_mnt in active_mounts:
            active_mounts.remove(base_mnt)
    base_bytes = dir_bytes(base_drv)
    note("dataset", "base_drive_bytes", base_bytes, "bytes")
    # ---- L2 dep CAS + L0 objects ----
    dep_root = os.path.join(W, "depcas")
    os.makedirs(dep_root + "/.pnpm/pkg@1/node_modules/pkg", exist_ok=True)
    write_fsync(dep_root + "/.pnpm/pkg@1/node_modules/pkg/cli.js", b"dep-cas-benchmark-marker\n" * 10)
    for i in range(10):
        write_fsync(dep_root + f"/dep{i}.txt", (f"dep-file-{i}-marker\n" * 10).encode())
    gitobjs = os.path.join(W, "gitobjs", "objects")
    os.makedirs(gitobjs + "/ab", exist_ok=True)
    write_fsync(gitobjs + "/ab/cdef", b"l0-object-benchmark\n")
    dep_bytes = dir_bytes(dep_root)
    git_bytes = dir_bytes(gitobjs)
    note("dataset", "dep_cas_bytes", dep_bytes, "bytes")
    note("dataset", "git_objects_bytes", git_bytes, "bytes")
    # ---- Fork 10 deltas via worktree-ctl (timed) ----
    rid = "ri.ontology.awaifs.worktree-mount.bench-wt"
    tier = "ri.ontology.awaifs.mount-tier-policy.default"
    fork_lat = []
    deltas = []
    for i in range(N_WT):
        delta = os.path.join(W, f"delta-wt{i}")
        scratch = os.path.join(W, f"fork-scratch-wt{i}")
        t0 = time.perf_counter()
        r = subprocess.run([NODE, CTL_SCRIPT, "fork-worktree-mount", "--execute", "--rid", rid, "--tier-policy-id", tier, "--transport", "nfsv3", "--mount-path", os.path.join(W, f"mnt-wt{i}"), "--key-ref", "keystore:bench", "--key-fingerprint", "sha256:bench", "--free-apfs-gib", "80", "--delta-drive", delta, "--scratch-dir", scratch, "--awaifs-bin", B, "--key-path", KEY], capture_output=True, text=True)
        ms = (time.perf_counter() - t0) * 1000.0
        fork_lat.append(round(ms, 3))
        ok = r.returncode == 0 and os.path.exists(delta)
        internal_ms = None
        try:
            internal_ms = json.loads(r.stdout.strip().splitlines()[-1]).get("latencyMs")
        except Exception:
            internal_ms = None
        note("fork", f"wt{i}_fork", round(ms, 3), "ms", ok, stdout=r.stdout.strip()[:200], stderr=r.stderr.strip()[:200], internal_ms=internal_ms)
        deltas.append(delta)
    note("fork", "fork_median_ms", round(statistics.median(fork_lat), 3), "ms")
    p95 = sorted(fork_lat)[max(0, int(len(fork_lat) * 0.95) - 1)] if fork_lat else 0
    note("fork", "fork_p95_ms", p95, "ms")
    note("fork", "fork_target_100ms", all(x < 100 for x in fork_lat), "bool")
    internals = [r.get("internal_ms") for r in rows if r["section"] == "fork" and isinstance(r.get("internal_ms"), (int, float))]
    if internals:
        note("fork", "fork_internal_median_ms", round(statistics.median(internals), 3), "ms")
        note("fork", "fork_internal_p95_ms", sorted(internals)[max(0, int(len(internals) * 0.95) - 1)], "ms")
        note("fork", "fork_internal_target_100ms", all(x < 100 for x in internals), "bool")
    # ---- Mount all 10 concurrently ----
    mounts = []
    for i in range(N_WT):
        mnt = os.path.join(W, f"mnt-wt{i}")
        lm = LayeredMount(i, deltas[i], mnt)
        lm.start(base_drv, dep_root, gitobjs)
        mounts.append(lm)
    try:
        # One copy-up edit per worktree + one new file per worktree
        for i, lm in enumerate(mounts):
            target = lm.mnt + f"/d{i % 5}/f{i:03}.txt"
            # f{i} exists in D{i%5} for i<60; edit it (copy-up)
            write_fsync(target, (f"wt{i}-copyup-marker-{i}\n" * 12).encode())
            write_fsync(lm.mnt + f"/wt{i}-new.txt", (f"wt{i}-new-file-marker\n").encode())
        # Give durable commits a moment to settle before measuring footprint
        time.sleep(1.0)
        # Disk footprint: shared + 10 deltas + scratches/fork scratches
        delta_bytes = [dir_bytes(d) for d in deltas]
        scratch_bytes = sum(dir_bytes(lm.scratch) for lm in mounts)
        shared_bytes = base_bytes + dep_bytes + git_bytes
        cow_total = shared_bytes + sum(delta_bytes) + scratch_bytes
        full_per_wt = base_bytes + dep_bytes + git_bytes
        full_total = full_per_wt * N_WT
        note("disk", "shared_bytes", shared_bytes, "bytes")
        note("disk", "sum_delta_bytes", sum(delta_bytes), "bytes")
        note("disk", "scratch_bytes", scratch_bytes, "bytes")
        note("disk", "cow_total_bytes", cow_total, "bytes")
        note("disk", "full_copies_total_bytes", full_total, "bytes")
        ratio = round(cow_total / full_total, 6) if full_total else 0
        note("disk", "cow_vs_full_ratio", ratio, "ratio")
        for i, db in enumerate(delta_bytes):
            note("disk", f"wt{i}_delta_bytes", db, "bytes")
        # Combined RSS across the 10 mount servers
        rss_each = []
        for lm in mounts:
            if lm.proc is not None:
                rss_each.append(rss_kib(lm.proc.pid))
        note("rss", "mount_rss_each_kib", rss_each, "KiB")
        note("rss", "mount_rss_total_kib", sum(rss_each), "KiB")
        # FilterSlab stats + search correctness vs rg for wt0
        st0 = query_stats(mounts[0].search)
        note("filterslab", "wt0_stats", st0, "json", st0 is not None)
        for idx in (0, 5, 9):
            lm = mounts[idx]
            for needle, expect_path in [(f"wt{idx}-copyup-marker-{idx}", f"d{idx % 5}/f{idx:03}.txt"), (f"wt{idx}-new-file-marker", f"wt{idx}-new.txt"), ("base-file-7-shared-marker", None)]:
                t0 = time.perf_counter()
                hits = query_search(lm.search, needle)
                ms = round((time.perf_counter() - t0) * 1000.0, 3)
                rg = subprocess.run(["rg", "-l", "-F", needle, lm.mnt], capture_output=True, text=True)
                rg_hits = sorted(p[len(lm.mnt) + 1:] for p in rg.stdout.splitlines() if p.strip())
                eq = hits is not None and sorted(hits) == rg_hits
                fn = hits is not None and all(h in hits for h in rg_hits)
                note("search", f"wt{idx}_{needle[:18]}", ms, "ms", eq and fn, needle=needle, hits=hits, rg=rg_hits, false_negatives=(len(rg_hits) - sum(1 for h in rg_hits if hits and h in hits)) if hits is not None else None)
        # Cross-worktree isolation spot check
        iso_ok = True
        try:
            c0 = open(mounts[0].mnt + "/d0/f000.txt", "rb").read()
            c1 = open(mounts[1].mnt + "/d0/f000.txt", "rb").read()
            iso_ok = c0.startswith(b"wt0-copyup") and c1.startswith(b"base-file-0")
        except OSError as e:
            iso_ok = False
            note("isolation", "error", str(e), "error", False)
        note("isolation", "wt0_edit_not_seen_by_wt1", iso_ok, "bool", iso_ok)
    finally:
        for lm in mounts:
            lm.stop()
    # Disk footprint after clean stop (durable commits flushed to delta drives)
    delta_bytes_after = [dir_bytes(d) for d in deltas]
    scratch_bytes_after = sum(dir_bytes(os.path.join(W, f"scratch-wt{i}")) for i in range(N_WT))
    cow_total_after = shared_bytes + sum(delta_bytes_after) + scratch_bytes_after
    note("disk", "sum_delta_bytes_after_stop", sum(delta_bytes_after), "bytes")
    note("disk", "scratch_bytes_after_stop", scratch_bytes_after, "bytes")
    note("disk", "cow_total_bytes_after_stop", cow_total_after, "bytes")
    note("disk", "cow_vs_full_ratio_after_stop", round(cow_total_after / full_total, 6) if full_total else 0, "ratio")
    for i, db in enumerate(delta_bytes_after):
        note("disk", f"wt{i}_delta_bytes_after_stop", db, "bytes")
    # Logical dataset comparison: shared logical bytes vs per-worktree logical delta payload
    logical_shared = 0
    for dp, _dn, fn in os.walk(dep_root):
        for f in fn:
            try: logical_shared += os.path.getsize(os.path.join(dp, f))
            except OSError: pass
    # base logical payload = sum of mounted file sizes recorded at build (60 files * 580B approx via drive list is unavailable here; use measured file bodies)
    logical_base_payload = 60 * len(("base-file-0-shared-marker\n" * 20).encode())
    note("disk", "logical_base_payload_bytes_est", logical_base_payload, "bytes")
    note("disk", "logical_dep_bytes", logical_shared, "bytes")
    # Stale mount check
    m_out = subprocess.run(["mount"], capture_output=True, text=True).stdout
    stale = [ln for ln in m_out.splitlines() if "127.0.0.1" in ln]
    note("cleanup", "stale_mounts", len(stale), "count", len(stale) == 0, lines=stale[:5])
    load2 = os.getloadavg()
    note("host", "loadavg_end", [round(x, 2) for x in load2], "load")
finally:
    for mnt in list(active_mounts):
        force_umount(mnt)
    for proc in procs:
        if proc.poll() is None:
            try:
                proc.kill()
                proc.wait(timeout=5)
            except Exception:
                pass
    shutil.rmtree(W, ignore_errors=True)
print(f"worktree_cow: {len(rows)} rows -> {OUT}")
