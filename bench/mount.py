#!/usr/bin/env python3
"""AWAI-4420: Benchmark mounted AwaiFS (loopback NFSv3) vs APFS on synthetic data.

  python3 bench/mount.py AWAIFS NEW-DIR RUNS OUT.jsonl

Dataset: 10,000 made-up text files (~3.9 KiB each, ~39 MB total) in 100 directories (seed 7,
matching bench/resident.py), committed in one Git commit.

Measures:
  1. Warm `git status --short` (clean, after 1-file edit, after 10-file edit):
     - AwaiFS mount (folder) + core.fsmonitor v2
     - AwaiFS mount (disk)   + core.fsmonitor v2
     - AwaiFS mount (folder), no fsmonitor
     - APFS (plain)
     - APFS + Git built-in core.fsmonitor=true
  2. Unmodified `find`, `grep -rlF`, `rg -lF` inside the mounted AwaiFS folder vs APFS,
     alongside indexed `awaifs ask SOCKET find|grep|sql` on the same mounted drive.

Every answer is verified against the ground-truth model. All mounts and temp dirs are
cleaned up in try/finally.
"""
import json
import os
import random
import shutil
import signal
import statistics
import subprocess
import sys
import tempfile
import time

if len(sys.argv) < 5:
    sys.exit("usage: bench/mount.py AWAIFS NEW-DIR RUNS OUT.jsonl")

B = os.path.abspath(sys.argv[1])
W = os.path.realpath(sys.argv[2])
RUNS = int(sys.argv[3])
OUT = os.path.abspath(sys.argv[4])
NODE = shutil.which("node", path="/opt/homebrew/opt/node@24/bin:" + os.environ.get("PATH", "")) or "node"
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MOUNT_SCRIPT = os.path.join(REPO_ROOT, "native", "mount.mts")

if shutil.disk_usage(os.path.dirname(W)).free < 45e9:
    sys.exit("too little free space (< 45 GB)")

os.makedirs(W, exist_ok=False)
SD = tempfile.mkdtemp(prefix="awbm-")
os.makedirs(os.path.dirname(OUT), exist_ok=True)
if os.path.exists(OUT):
    os.unlink(OUT)

rows = []
active_mounts = []


def note(section, tool, what, sec, right, **extra):
    row = {
        "section": section,
        "tool": tool,
        "what": what,
        "ms": round(sec * 1000.0, 3),
        "right": bool(right),
        **extra,
    }
    rows.append(row)
    with open(OUT, "a") as f:
        f.write(json.dumps(row) + "\n")


def git_env():
    return {
        **os.environ,
        "GIT_CONFIG_GLOBAL": "/dev/null",
        "GIT_AUTHOR_NAME": "t",
        "GIT_AUTHOR_EMAIL": "t@example.invalid",
        "GIT_COMMITTER_NAME": "t",
        "GIT_COMMITTER_EMAIL": "t@example.invalid",
    }


def run_cmd(cmd, cwd=None, allow_rc=(0,)):
    p = subprocess.run(cmd, cwd=cwd, env=git_env(), capture_output=True, stdin=subprocess.DEVNULL)
    if p.returncode not in allow_rc:
        raise RuntimeError(f"cmd failed: {cmd} rc={p.returncode} err={p.stderr.decode('utf8', 'replace')[-400:]}")
    return p.stdout.decode("utf8", "replace")


def force_umount(mnt):
    if not os.path.exists(mnt):
        return
    r = subprocess.run(["/sbin/umount", mnt], capture_output=True, text=True, timeout=8)
    if r.returncode != 0:
        subprocess.run(["/sbin/umount", "-f", mnt], capture_output=True, text=True, timeout=10)


class MountHandle:
    def __init__(self, drive, key, mnt, name):
        self.drive = drive
        self.key = key
        self.mnt = mnt
        self.fsock = os.path.join(SD, f"{name}-fsmon.sock")
        self.ssock = os.path.join(SD, f"{name}-serve.sock")
        self.stage = os.path.join(W, f"stage-{name}")
        self.proc = None

    def start(self):
        cmd = [
            NODE,
            MOUNT_SCRIPT,
            B,
            self.drive,
            self.key,
            self.mnt,
            "--fsmonitor-socket",
            self.fsock,
            "--serve-socket",
            self.ssock,
            "--staging-dir",
            self.stage,
        ]
        self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        line = self.proc.stdout.readline()
        if not line:
            err = self.proc.stderr.read()
            raise RuntimeError(f"mount failed: {err}")
        active_mounts.append(self.mnt)
        return json.loads(line)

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


def write_fsync(path, text):
    data = text.encode("utf8")
    fd = os.open(path, os.O_WRONLY | os.O_TRUNC)
    try:
        mv = memoryview(data)
        off = 0
        while off < len(mv):
            off += os.write(fd, mv[off:])
        os.fsync(fd)
    finally:
        os.close(fd)


def norm_paths(out):
    return sorted(x.removeprefix("./") for x in out.splitlines() if x)


try:
    # -------------------------------------------------------------------------
    # Build synthetic 10,000-file dataset (seed 7, matching bench/resident.py)
    # -------------------------------------------------------------------------
    N = 10000
    r = random.Random(7)
    KEY = os.path.join(W, "key")
    open(KEY, "wb").write(r.randbytes(32))

    APFS_PLAIN = os.path.join(W, "apfs-plain")
    APFS_FSMON = os.path.join(W, "apfs-fsmon")
    os.makedirs(APFS_PLAIN)

    words = ["".join(r.choices("abcdefghijklmnopqrstuvwxyz", k=r.randrange(3, 9))) for _ in range(4000)]
    names = [f"d{i % 100:02d}/file-{i:05d}.txt" for i in range(N)]
    body = {}
    for i, n in enumerate(names):
        txt = "\n".join(" ".join(r.choices(words, k=10)) for _ in range(60)) + (
            "\nneedle_xyzzy here\n" if i % 1000 == 5 else "\n"
        )
        body[n] = txt
        full = os.path.join(APFS_PLAIN, n)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        open(full, "w").write(txt)

    word = words[0]
    has_word = lambda w: sorted(n for n in names if w in body[n])
    want_find = sorted(n for n in names if "file-0424" in n)
    want_grep10 = has_word("needle_xyzzy")
    want_grep0 = []
    want_grep_many = has_word(word)

    # Create Git repo on APFS_PLAIN (disable background gc.auto; pack objects cleanly while keeping refs)
    run_cmd(["git", "init", "-q"], cwd=APFS_PLAIN)
    run_cmd(["git", "add", "."], cwd=APFS_PLAIN)
    run_cmd(["git", "-c", "gc.auto=0", "commit", "-qm", "initial"], cwd=APFS_PLAIN)
    run_cmd(["git", "repack", "-adq"], cwd=APFS_PLAIN)

    # Save exact 10,000-file Git repo into both AwaiFS folder drive and AwaiFS disk drive!
    DRV_FOLDER = os.path.join(W, "drive-folder")
    DRV_DISK = os.path.join(W, "drive-disk")
    run_cmd([B, "save-dir", DRV_FOLDER, KEY, APFS_PLAIN, "1"])
    run_cmd([B, "format", DRV_DISK, "256"])
    run_cmd([B, "save-dir", DRV_DISK, KEY, APFS_PLAIN, "1"])

    # Also clone APFS_PLAIN -> APFS_FSMON for Git built-in core.fsmonitor=true comparison
    shutil.copytree(APFS_PLAIN, APFS_FSMON)

    MNT_FOLDER = os.path.join(W, "mnt-folder")
    MNT_DISK = os.path.join(W, "mnt-disk")
    mh_folder = MountHandle(DRV_FOLDER, KEY, MNT_FOLDER, "folder")
    mh_disk = MountHandle(DRV_DISK, KEY, MNT_DISK, "disk")
    mh_folder.start()
    mh_disk.start()

    try:
        # ---------------------------------------------------------------------
        # Part 1: Warm `git status --short` (clean, 1-file edit, 10-file edit)
        # ---------------------------------------------------------------------
        edit1_files = [names[0]]
        edit10_files = [names[i * 1000] for i in range(10)]

        # Enable Git built-in fsmonitor + untrackedCache on APFS_FSMON (equal footing with AwaiFS fsmonitor)
        run_cmd(["git", "config", "core.fsmonitor", "true"], cwd=APFS_FSMON)
        run_cmd(["git", "config", "core.untrackedCache", "true"], cwd=APFS_FSMON)
        # Enable AwaiFS fsmonitor + allowRemote (loopback NFS lacks MNT_LOCAL) + untrackedCache on MNT_DISK
        run_cmd(["git", "config", "core.fsmonitor", f"'{B}' fsmonitor '{mh_disk.fsock}'"], cwd=MNT_DISK)
        run_cmd(["git", "config", "core.fsmonitorHookVersion", "2"], cwd=MNT_DISK)
        run_cmd(["git", "config", "fsmonitor.allowRemote", "true"], cwd=MNT_DISK)
        run_cmd(["git", "config", "core.untrackedCache", "true"], cwd=MNT_DISK)

        def measure_git_suite(tool_name, repo_dir, enable_awaifs_fsmon=None):
            if enable_awaifs_fsmon is True:
                run_cmd(["git", "config", "core.fsmonitor", f"'{B}' fsmonitor '{mh_folder.fsock}'"], cwd=repo_dir)
                run_cmd(["git", "config", "core.fsmonitorHookVersion", "2"], cwd=repo_dir)
                run_cmd(["git", "config", "fsmonitor.allowRemote", "true"], cwd=repo_dir)
                run_cmd(["git", "config", "core.untrackedCache", "true"], cwd=repo_dir)
            elif enable_awaifs_fsmon is False:
                subprocess.run(["git", "config", "--unset", "core.fsmonitor"], cwd=repo_dir, env=git_env(), capture_output=True)
                subprocess.run(["git", "config", "--unset", "core.fsmonitorHookVersion"], cwd=repo_dir, env=git_env(), capture_output=True)
                subprocess.run(["git", "config", "--unset", "fsmonitor.allowRemote"], cwd=repo_dir, env=git_env(), capture_output=True)
                subprocess.run(["git", "config", "--unset", "core.untrackedCache"], cwd=repo_dir, env=git_env(), capture_output=True)

            # Warm up (primes OS page cache + Git fsmonitor FSMN token in .git/index)
            st_w = run_cmd(["git", "status", "--short"], cwd=repo_dir)
            assert st_w == "", f"warmup not clean for {tool_name}: {st_w!r}"
            st_w2 = run_cmd(["git", "status", "--short"], cwd=repo_dir)
            assert st_w2 == "", st_w2

            # Clean runs
            for _ in range(RUNS):
                t0 = time.perf_counter()
                out = run_cmd(["git", "status", "--short"], cwd=repo_dir)
                dt = time.perf_counter() - t0
                note("git_status", tool_name, "clean", dt, out == "")

            # 1-file edit runs
            want1 = sorted(f" M {p}" for p in edit1_files)
            for k in range(RUNS):
                for p in edit1_files:
                    write_fsync(os.path.join(repo_dir, p), body[p] + f"# edit {k}\n")
                t0 = time.perf_counter()
                out = run_cmd(["git", "status", "--short"], cwd=repo_dir)
                dt = time.perf_counter() - t0
                got = sorted(out.splitlines())
                note("git_status", tool_name, "after 1-file edit", dt, got == want1)
                for p in edit1_files:
                    write_fsync(os.path.join(repo_dir, p), body[p])
                # Re-sync clean index token
                assert run_cmd(["git", "status", "--short"], cwd=repo_dir) == ""

            # 10-file edit runs
            want10 = sorted(f" M {p}" for p in edit10_files)
            for k in range(RUNS):
                for p in edit10_files:
                    write_fsync(os.path.join(repo_dir, p), body[p] + f"# edit10 {k}\n")
                t0 = time.perf_counter()
                out = run_cmd(["git", "status", "--short"], cwd=repo_dir)
                dt = time.perf_counter() - t0
                got = sorted(out.splitlines())
                note("git_status", tool_name, "after 10-file edit", dt, got == want10)
                for p in edit10_files:
                    write_fsync(os.path.join(repo_dir, p), body[p])
                assert run_cmd(["git", "status", "--short"], cwd=repo_dir) == ""

        # Measure all 5 git status configurations
        measure_git_suite("APFS (plain)", APFS_PLAIN)
        measure_git_suite("APFS + built-in fsmonitor", APFS_FSMON)
        measure_git_suite("AwaiFS mount (folder) + fsmonitor", MNT_FOLDER, enable_awaifs_fsmon=True)
        measure_git_suite("AwaiFS mount (disk) + fsmonitor", MNT_DISK)
        measure_git_suite("AwaiFS mount (folder), no fsmonitor", MNT_FOLDER, enable_awaifs_fsmon=False)

        # ---------------------------------------------------------------------
        # Part 2: Unmodified `find`, `grep`, `rg` on mounted AwaiFS vs APFS
        #         + indexed `awaifs ask` (find / grep / Ontology SQL) on same mount
        # ---------------------------------------------------------------------
        def make_search_jobs():
            jobs = []
            # Unmodified `find`
            for label, cwd in [
                ("APFS", APFS_PLAIN),
                ("AwaiFS mount (folder)", MNT_FOLDER),
                ("AwaiFS mount (disk)", MNT_DISK),
            ]:
                jobs.append((
                    label,
                    "find (10 files)",
                    ["find", ".", "-path", "./.git", "-prune", "-o", "-type", "f", "-path", "*file-0424*", "-print"],
                    cwd,
                    want_find,
                    (0,),
                    "paths",
                ))
                for qname, needle, expected in [
                    ("grep -rlF (10 files)", "needle_xyzzy", want_grep10),
                    ("grep -rlF (0 files)", "needle_absent", want_grep0),
                    (f"grep -rlF ({len(want_grep_many)} files)", word, want_grep_many),
                ]:
                    jobs.append((
                        label,
                        qname,
                        ["grep", "-rlF", "--exclude-dir=.git", needle, "."],
                        cwd,
                        expected,
                        (0, 1),
                        "paths",
                    ))
                for qname, needle, expected in [
                    ("rg -lF (10 files)", "needle_xyzzy", want_grep10),
                    ("rg -lF (0 files)", "needle_absent", want_grep0),
                    (f"rg -lF ({len(want_grep_many)} files)", word, want_grep_many),
                ]:
                    jobs.append((
                        label,
                        qname,
                        ["rg", "-lF", needle, "."],
                        cwd,
                        expected,
                        (0, 1),
                        "paths",
                    ))

            # Indexed AwaiFS commands on the SAME mounted drives (`awaifs ask SOCKET ...`)
            for label, ssock in [
                ("AwaiFS ask (folder)", mh_folder.ssock),
                ("AwaiFS ask (disk)", mh_disk.ssock),
            ]:
                jobs.append((
                    label,
                    "find (10 files)",
                    [B, "ask", ssock, "find", "file-0424"],
                    None,
                    want_find,
                    (0,),
                    "ask_paths",
                ))
                jobs.append((
                    label,
                    "Ontology SQL find (10 files)",
                    [B, "ask", ssock, "sql", "SELECT path FROM File WHERE path LIKE '%file-0424%' AND path NOT LIKE '.git/%' ORDER BY path"],
                    None,
                    want_find,
                    (0,),
                    "sql_paths",
                ))
                for qname, needle, expected in [
                    ("grep (10 files)", "needle_xyzzy", want_grep10),
                    ("grep (0 files)", "needle_absent", want_grep0),
                    (f"grep ({len(want_grep_many)} files)", word, want_grep_many),
                ]:
                    jobs.append((
                        label,
                        qname,
                        [B, "ask", ssock, "grep", "names", needle],
                        None,
                        expected,
                        (0,),
                        "ask_paths",
                    ))
            return jobs

        jobs = make_search_jobs()
        # 1 warmup pass (populates OS page cache + mount in-memory decrypted cache) + RUNS measured passes
        for pass_idx in range(RUNS + 1):
            order = list(jobs)
            r.shuffle(order)
            for tool, what, cmd, cwd, expected, allow_rc, mode in order:
                t0 = time.perf_counter()
                out = run_cmd(cmd, cwd=cwd, allow_rc=allow_rc)
                dt = time.perf_counter() - t0
                if mode == "paths":
                    got = norm_paths(out)
                elif mode == "ask_paths":
                    got = sorted(x for x in out.splitlines() if x and not x.startswith(".git/"))
                elif mode == "sql_paths":
                    parsed = json.loads(out)
                    got = sorted(row[0] for row in parsed["rows"]) if parsed.get("ok") else []
                else:
                    got = []
                ok = got == expected
                if not ok:
                    print(f"MISMATCH {tool} / {what}: got={len(got)} want={len(expected)}", flush=True)
                if pass_idx > 0:
                    note("search", tool, what, dt, ok)

    finally:
        # Stop Git built-in fsmonitor daemon cleanly before removing APFS_FSMON
        subprocess.run(["git", "fsmonitor--daemon", "stop"], cwd=APFS_FSMON, env=git_env(), capture_output=True)
        mh_folder.stop()
        mh_disk.stop()

    # Print clean summary tables
    for sec in ("git_status", "search"):
        print(f"\n=== {sec} (median ms, runs={RUNS}) ===", flush=True)
        sec_rows = [q for q in rows if q["section"] == sec]
        whats = list(dict.fromkeys(q["what"] for q in sec_rows))
        tools = list(dict.fromkeys(q["tool"] for q in sec_rows))
        for what in whats:
            parts = []
            for tool in tools:
                xs = [q for q in sec_rows if q["tool"] == tool and q["what"] == what]
                if not xs:
                    continue
                med = statistics.median(q["ms"] for q in xs)
                flag = "" if all(q["right"] for q in xs) else " WRONG"
                parts.append(f"{tool}: {med:.1f}{flag}")
            print(f"  {what:28} | " + " | ".join(parts), flush=True)

finally:
    for mnt in list(active_mounts):
        force_umount(mnt)
    shutil.rmtree(W, ignore_errors=True)
    shutil.rmtree(SD, ignore_errors=True)
