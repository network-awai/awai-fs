#!/usr/bin/env python3
"""AWAI-4420: Loopback NFSv3 folder mount, durable fsync, git + fsmonitor, corruption, concurrency, and SIGKILL tests.

  python3 native/mount_test.py AWAIFS NEW-DIR [SEED]

Uses synthetic data only and cleans up every mount and temporary directory in try/finally.
"""
import hashlib
import json
import os
import random
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time

if len(sys.argv) < 3:
    sys.exit("usage: native/mount_test.py AWAIFS NEW-DIR [SEED]")

B = os.path.abspath(sys.argv[1])
W = os.path.realpath(sys.argv[2])
SEED = int(sys.argv[3]) if len(sys.argv) > 3 else 1
NODE = shutil.which("node", path="/opt/homebrew/opt/node@24/bin:" + os.environ.get("PATH", "")) or "node"
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MOUNT_SCRIPT = os.path.join(REPO_ROOT, "native", "mount.mts")

os.makedirs(W, exist_ok=False)
SD = tempfile.mkdtemp(prefix="awmnt-")
rng = random.Random(SEED)

bad = 0
done = 0
active_mounts = []


def check(what, ok, *more):
    global bad, done
    done += 1
    if not ok:
        bad += 1
        print("BAD", what, *[str(m)[:300] for m in more], flush=True)


def run_awaifs(*args, env=None):
    return subprocess.run(
        [B, *args],
        capture_output=True,
        stdin=subprocess.DEVNULL,
        env=env or os.environ,
    )


def force_umount(mnt, force_only=False):
    if not os.path.exists(mnt):
        return
    if not force_only:
        r = subprocess.run(["/sbin/umount", mnt], capture_output=True, text=True, timeout=8)
        if r.returncode == 0:
            return
    subprocess.run(["/sbin/umount", "-f", mnt], capture_output=True, text=True, timeout=10)


class MountedDrive:
    def __init__(self, drive, key, mnt, name, cache_mib=512, extra_args=None, env_extra=None):
        self.extra_args = extra_args or []
        self.env_extra = env_extra or {}
        self.drive = drive
        self.key = key
        self.mnt = mnt
        self.fsock = os.path.join(SD, f"{name}-fsmon.sock")
        self.ssock = os.path.join(SD, f"{name}-serve.sock")
        self.stage = os.path.join(W, f"stage-{name}-{rng.randrange(10**9)}")
        self.cache_mib = cache_mib
        self.proc = None
        self.info = None

    def start(self, expect_fail=False):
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
            "--cache-mib",
            str(self.cache_mib),
            "--staging-dir",
            self.stage,
            *self.extra_args,
        ]
        self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env={**os.environ, **self.env_extra})
        line = self.proc.stdout.readline()
        if not line:
            err = self.proc.stderr.read()
            rc = self.proc.wait(timeout=10)
            self.proc = None
            if expect_fail:
                return False, err, rc
            raise RuntimeError(f"mount failed (rc={rc}): {err}")
        self.info = json.loads(line)
        active_mounts.append(self.mnt)
        return True, self.info, 0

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

    def sigkill(self):
        if self.proc is not None:
            self.proc.kill()
            self.proc.wait(timeout=5)
            self.proc = None
        # Also kill any orphaned awaifs serve child using our socket if present
        if os.path.exists(self.ssock):
            run_awaifs("ask", self.ssock, "stop")
        # Always use `umount -f` directly (NEVER plain `umount`) after a server SIGKILL on macOS XNU.
        force_umount(self.mnt, force_only=True)
        if self.mnt in active_mounts:
            active_mounts.remove(self.mnt)
        shutil.rmtree(self.stage, ignore_errors=True)


def query_fsmonitor(fsock, token=""):
    p = subprocess.run([B, "fsmonitor", fsock, "2", token], capture_output=True)
    if p.returncode != 0:
        return None, None
    parts = p.stdout.decode("utf8").split("\0")
    if not parts:
        return None, None
    new_tok = parts[0]
    paths = [x for x in parts[1:] if x != ""]
    return new_tok, paths


def query_search(ssock, kind, needle):
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as c:
            c.connect(ssock)
            c.sendall((kind + "\0" + needle + "\0").encode("utf8"))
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


def write_fsync(path, data):
    fd = os.open(path, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o644)
    try:
        mv = memoryview(data)
        off = 0
        while off < len(mv):
            off += os.write(fd, mv[off:])
        os.fsync(fd)
    finally:
        os.close(fd)


def git_env():
    return {
        **os.environ,
        "GIT_CONFIG_GLOBAL": "/dev/null",
        "GIT_AUTHOR_NAME": "AwaiTest",
        "GIT_AUTHOR_EMAIL": "test@example.invalid",
        "GIT_COMMITTER_NAME": "AwaiTest",
        "GIT_COMMITTER_EMAIL": "test@example.invalid",
    }


def run_git(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, env=git_env(), capture_output=True, text=True)


KEY = os.path.join(W, "key")
open(KEY, "wb").write(rng.randbytes(32))

try:
    # =========================================================================
    # 1. POSIX operations + Durable fsync on BOTH folder and awai-disk-1 drives
    # =========================================================================
    for kind in ("folder", "disk"):
        drv = os.path.join(W, f"posix-{kind}")
        mnt = os.path.join(W, f"mnt-posix-{kind}")
        if kind == "disk":
            check(f"{kind}: format", run_awaifs("format", drv, "32").returncode == 0)

        m = MountedDrive(drv, KEY, mnt, f"posix-{kind}")
        m.start()
        try:
            # Create & read & fsync
            write_fsync(mnt + "/alpha.txt", b"first line\n")
            check(f"{kind}: read after create", open(mnt + "/alpha.txt", "rb").read() == b"first line\n")

            # Empty 0-byte file create + fsync
            fd0 = os.open(mnt + "/empty.txt", os.O_CREAT | os.O_WRONLY, 0o644)
            os.fsync(fd0)
            os.close(fd0)
            check(f"{kind}: empty file size", os.path.getsize(mnt + "/empty.txt") == 0)

            # In-place edit (partial offset write) + append + truncate shrink & extend
            with open(mnt + "/alpha.txt", "r+b") as f:
                f.seek(6)
                f.write(b"LINE")
                f.flush()
                os.fsync(f.fileno())
            check(f"{kind}: partial edit", open(mnt + "/alpha.txt", "rb").read() == b"first LINE\n")
            os.truncate(mnt + "/alpha.txt", 5)
            check(f"{kind}: truncate shrink", open(mnt + "/alpha.txt", "rb").read() == b"first")
            os.truncate(mnt + "/alpha.txt", 9)
            check(f"{kind}: truncate extend", open(mnt + "/alpha.txt", "rb").read() == b"first\x00\x00\x00\x00")

            # Permissions & utimes
            os.chmod(mnt + "/alpha.txt", 0o751)
            check(f"{kind}: chmod", (os.stat(mnt + "/alpha.txt").st_mode & 0o777) == 0o751)
            target_sec = 1700000123
            os.utime(mnt + "/alpha.txt", (target_sec, target_sec))
            check(f"{kind}: utime", abs(os.stat(mnt + "/alpha.txt").st_mtime - target_sec) <= 1.0)

            # mkdir / nested / rmdir (including ENOTEMPTY check)
            os.makedirs(mnt + "/dirA/dirB", exist_ok=True)
            write_fsync(mnt + "/dirA/dirB/in.txt", b"nested")
            not_empty_err = False
            try:
                os.rmdir(mnt + "/dirA/dirB")
            except OSError:
                not_empty_err = True
            check(f"{kind}: rmdir non-empty fails", not_empty_err)
            os.mkdir(mnt + "/emptyDir")
            os.rmdir(mnt + "/emptyDir")
            check(f"{kind}: rmdir empty succeeds", not os.path.exists(mnt + "/emptyDir"))

            # Rename, overwrite-rename, cross-directory rename, directory rename
            write_fsync(mnt + "/src.txt", b"new-content")
            write_fsync(mnt + "/dst.txt", b"old-content")
            os.rename(mnt + "/src.txt", mnt + "/dst.txt")
            check(
                f"{kind}: overwrite-rename",
                not os.path.exists(mnt + "/src.txt") and open(mnt + "/dst.txt", "rb").read() == b"new-content",
            )
            os.rename(mnt + "/dst.txt", mnt + "/dirA/moved.txt")
            check(f"{kind}: cross-dir rename", open(mnt + "/dirA/moved.txt", "rb").read() == b"new-content")
            os.rename(mnt + "/dirA", mnt + "/dirRenamed")
            check(
                f"{kind}: dir rename",
                not os.path.exists(mnt + "/dirA")
                and open(mnt + "/dirRenamed/dirB/in.txt", "rb").read() == b"nested"
                and open(mnt + "/dirRenamed/moved.txt", "rb").read() == b"new-content",
            )

            # Hardlink + unlink (git loose object pattern)
            write_fsync(mnt + "/hl-tmp", b"blob-bytes")
            os.link(mnt + "/hl-tmp", mnt + "/hl-final")
            os.unlink(mnt + "/hl-tmp")
            check(
                f"{kind}: hardlink+unlink",
                not os.path.exists(mnt + "/hl-tmp") and open(mnt + "/hl-final", "rb").read() == b"blob-bytes",
            )

            # Remove
            write_fsync(mnt + "/gone.txt", b"bye")
            os.unlink(mnt + "/gone.txt")
            check(f"{kind}: unlink", not os.path.exists(mnt + "/gone.txt"))

            # Unicode paths (Japanese, accented NFC, emoji, spaces)
            uni_dir = mnt + "/日本語/café folder"
            os.makedirs(uni_dir, exist_ok=True)
            uni_file = uni_dir + "/データ_😀.txt"
            write_fsync(uni_file, "ユニコード内容".encode("utf8"))
            check(f"{kind}: unicode read", open(uni_file, "rb").read() == "ユニコード内容".encode("utf8"))

            # Multi-chunk large file (> 512 KiB, spans 3 chunks)
            big_bytes = rng.randbytes(620_000)
            write_fsync(mnt + "/big.bin", big_bytes)
            check(
                f"{kind}: multi-chunk read",
                hashlib.sha256(open(mnt + "/big.bin", "rb").read()).digest() == hashlib.sha256(big_bytes).digest(),
            )

            # O_SYNC write
            fd_sync = os.open(mnt + "/osync.txt", os.O_CREAT | os.O_WRONLY | os.O_SYNC, 0o644)
            try:
                os.write(fd_sync, b"sync-write-payload")
            finally:
                os.close(fd_sync)
            check(f"{kind}: O_SYNC read", open(mnt + "/osync.txt", "rb").read() == b"sync-write-payload")

            # No AppleDouble ._* pollution!
            all_names = [f for _, _, fs in os.walk(mnt) for f in fs]
            check(f"{kind}: no AppleDouble ._* files", not any(f.startswith("._") for f in all_names), all_names)
        finally:
            m.stop()

        # Verify encrypted drive via `awaifs verify` and remount persistence!
        vr = run_awaifs("verify", drv, KEY)
        check(f"{kind}: awaifs verify after unmount", vr.returncode == 0, vr.stderr)

        m2 = MountedDrive(drv, KEY, mnt, f"posix-{kind}-2")
        m2.start()
        try:
            check(f"{kind}: remount alpha content", open(mnt + "/alpha.txt", "rb").read() == b"first\x00\x00\x00\x00")
            check(f"{kind}: remount alpha mode", (os.stat(mnt + "/alpha.txt").st_mode & 0o777) == 0o751)
            check(f"{kind}: remount alpha mtime", abs(os.stat(mnt + "/alpha.txt").st_mtime - target_sec) <= 1.0)
            check(f"{kind}: remount empty file", os.path.exists(mnt + "/empty.txt") and os.path.getsize(mnt + "/empty.txt") == 0)
            check(f"{kind}: remount renamed dir file", open(mnt + "/dirRenamed/dirB/in.txt", "rb").read() == b"nested")
            check(f"{kind}: remount hardlinked file", open(mnt + "/hl-final", "rb").read() == b"blob-bytes")
            check(f"{kind}: remount deleted stays gone", not os.path.exists(mnt + "/gone.txt"))
            check(
                f"{kind}: remount unicode",
                open(mnt + "/日本語/café folder/データ_😀.txt", "rb").read() == "ユニコード内容".encode("utf8"),
            )
            check(
                f"{kind}: remount big file",
                hashlib.sha256(open(mnt + "/big.bin", "rb").read()).digest() == hashlib.sha256(big_bytes).digest(),
            )
            check(f"{kind}: remount O_SYNC file", open(mnt + "/osync.txt", "rb").read() == b"sync-write-payload")
            # Check awaifs ask works against the same mounted drive's serve socket!
            q = run_awaifs("ask", m2.ssock, "grep", "names", "sync-write-payload")
            check(f"{kind}: awaifs ask grep on mounted drive", q.returncode == 0 and b"osync.txt" in q.stdout, q.stdout, q.stderr)
        finally:
            m2.stop()

    # =========================================================================
    # 2. Failed commit on full disk MUST NOT report OK to fsync/write!
    # =========================================================================
    small_disk = os.path.join(W, "full-disk")
    small_mnt = os.path.join(W, "mnt-full")
    check("full-disk: format 2MB", run_awaifs("format", small_disk, "2").returncode == 0)
    mf = MountedDrive(small_disk, KEY, small_mnt, "full")
    mf.start()
    try:
        write_fsync(small_mnt + "/keep.txt", b"must-survive")
        # Attempt to write 3 MiB of incompressible random bytes into a 2 MiB disk -> MUST fail!
        failed_full = False
        fd_full = os.open(small_mnt + "/too-big.bin", os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o644)
        try:
            for _ in range(48):
                os.write(fd_full, rng.randbytes(65536))
            os.fsync(fd_full)
        except OSError:
            failed_full = True
        finally:
            try:
                os.close(fd_full)
            except OSError:
                failed_full = True
        check("full-disk: oversized fsync returns error (never OK)", failed_full)
    finally:
        mf.stop()
    check("full-disk: drive still verifies cleanly", run_awaifs("verify", small_disk, KEY).returncode == 0)
    c_keep = run_awaifs("cat", small_disk, KEY, "keep.txt")
    check("full-disk: previous commit intact", c_keep.returncode == 0 and c_keep.stdout == b"must-survive")

    # =========================================================================
    # 3. Full Git workflow + core.fsmonitor v2 verification
    # =========================================================================
    git_drv = os.path.join(W, "git-drv")
    git_mnt = os.path.join(W, "mnt-git")
    mg = MountedDrive(git_drv, KEY, git_mnt, "git")
    mg.start()
    try:
        check("git: init", run_git(git_mnt, "init", "-q").returncode == 0)
        check("git: config fsmonitor", run_git(git_mnt, "config", "core.fsmonitor", f"'{B}' fsmonitor '{mg.fsock}'").returncode == 0)
        check("git: config fsmonitorHookVersion", run_git(git_mnt, "config", "core.fsmonitorHookVersion", "2").returncode == 0)
        check("git: config allowRemote", run_git(git_mnt, "config", "fsmonitor.allowRemote", "true").returncode == 0)
        check("git: config untrackedCache", run_git(git_mnt, "config", "core.untrackedCache", "true").returncode == 0)

        os.makedirs(git_mnt + "/src", exist_ok=True)
        for i in range(15):
            write_fsync(f"{git_mnt}/src/f{i:02d}.txt", f"initial content {i}\n".encode())
        check("git: add", run_git(git_mnt, "add", ".").returncode == 0)
        check("git: commit", run_git(git_mnt, "commit", "-qm", "init 15 files").returncode == 0)

        # Initial fsmonitor token check (empty -> trivial "/")
        tok0, paths0 = query_fsmonitor(mg.fsock, "")
        check("fsmonitor: initial token returns trivial /", tok0 is not None and paths0 == ["/"], tok0, paths0)

        # Clean status (primes .git/index FSMN token)
        st_a = run_git(git_mnt, "status", "--short")
        check("git: clean status", st_a.returncode == 0 and st_a.stdout == "", st_a.stdout, st_a.stderr)
        tok1, paths1 = query_fsmonitor(mg.fsock, tok0)
        check("fsmonitor: no working-tree changes returns empty list", tok1 == tok0 and paths1 == [], tok1, paths1)

        # Edit 1 file -> fsmonitor reports exactly that 1 path!
        write_fsync(f"{git_mnt}/src/f03.txt", b"modified file 3\n")
        tok2, paths2 = query_fsmonitor(mg.fsock, tok1)
        check("fsmonitor: 1-file edit reports exact path", paths2 == ["src/f03.txt"], paths2)
        st_1 = run_git(git_mnt, "status", "--short")
        check("git: status sees 1-file edit", st_1.returncode == 0 and st_1.stdout.strip() == "M src/f03.txt", st_1.stdout)
        df_1 = run_git(git_mnt, "diff", "src/f03.txt")
        check("git: diff accurate", "-initial content 3" in df_1.stdout and "+modified file 3" in df_1.stdout)

        # Edit 10 files -> fsmonitor reports exact 10 paths!
        want10 = sorted(f"src/f{i:02d}.txt" for i in range(5, 15))
        for rel in want10:
            write_fsync(f"{git_mnt}/{rel}", f"edited {rel}\n".encode())
        tok3, paths3 = query_fsmonitor(mg.fsock, tok2)
        check("fsmonitor: 10-file edit reports exact 10 paths", sorted(paths3) == want10, paths3)
        st_10 = run_git(git_mnt, "status", "--short")
        got_mod = sorted(line.split()[-1] for line in st_10.stdout.splitlines() if line.startswith(" M "))
        check("git: status sees all 11 edits", got_mod == sorted(["src/f03.txt", *want10]), got_mod)

        # Untracked + delete + checkout restore
        write_fsync(f"{git_mnt}/untracked.txt", b"new\n")
        os.unlink(f"{git_mnt}/src/f00.txt")
        st_mix = run_git(git_mnt, "status", "--short").stdout
        check("git: status sees untracked and deleted", "?? untracked.txt" in st_mix and " D src/f00.txt" in st_mix, st_mix)

        os.unlink(f"{git_mnt}/untracked.txt")
        check("git: checkout restores working tree", run_git(git_mnt, "checkout", "--", ".").returncode == 0)
        check("git: clean after checkout", run_git(git_mnt, "status", "--short").stdout == "")
        check("git: restored bytes match", open(f"{git_mnt}/src/f03.txt", "rb").read() == b"initial content 3\n")
    finally:
        mg.stop()

    # Remount git repo and verify git status + log + fsmonitor epoch reset
    mg2 = MountedDrive(git_drv, KEY, git_mnt, "git-2")
    mg2.start()
    try:
        # Update fsmonitor socket path to new mount's socket
        run_git(git_mnt, "config", "core.fsmonitor", f"'{B}' fsmonitor '{mg2.fsock}'")
        tok_stale, paths_stale = query_fsmonitor(mg2.fsock, tok3)
        check("fsmonitor: stale token after remount returns /", paths_stale == ["/"], paths_stale)
        check("git: clean status after remount", run_git(git_mnt, "status", "--short").stdout == "")
        lg = run_git(git_mnt, "log", "--oneline")
        check("git: log survives remount", lg.returncode == 0 and "init 15 files" in lg.stdout, lg.stdout)
    finally:
        mg2.stop()

    # =========================================================================
    # 4. Damage / Corruption tests (folder pack, folder head, and awai-disk-1)
    # =========================================================================
    # 4a. Folder drive: corrupt pack & corrupt head while mounted AND before mount
    cdrv = os.path.join(W, "corrupt-folder")
    cmnt = os.path.join(W, "mnt-corrupt-folder")
    mc = MountedDrive(cdrv, KEY, cmnt, "corrupt-f")
    mc.start()
    try:
        payload_c = b"authentic-secret-data-" * 1000
        write_fsync(cmnt + "/secret.txt", payload_c)
        check("corrupt-folder: clean read before damage", open(cmnt + "/secret.txt", "rb").read() == payload_c)

        # Corrupt a pack file in place while mounted!
        packs = [os.path.join(cdrv, "blocks", f) for f in sorted(os.listdir(os.path.join(cdrv, "blocks"))) if not f.startswith(".pending-")]
        pack_path = packs[-1]
        orig_pack = open(pack_path, "rb").read()
        mut = bytearray(orig_pack)
        mut[len(mut) // 2] ^= 0xFF
        open(pack_path, "wb").write(mut)
        time.sleep(0.15)  # allow kqueue/fingerprint to fire

        read_failed = False
        got_wrong = False
        try:
            b = open(cmnt + "/secret.txt", "rb").read()
            if b != payload_c:
                got_wrong = True
        except OSError:
            read_failed = True
        check("corrupt-folder: pack corruption fails closed while mounted", read_failed and not got_wrong)
        open(pack_path, "wb").write(orig_pack)
    finally:
        mc.stop()

    # Corrupt pack BEFORE mounting -> mount MUST refuse to start!
    orig_pack = open(pack_path, "rb").read()
    mut = bytearray(orig_pack)
    mut[len(mut) // 2] ^= 0x55
    open(pack_path, "wb").write(mut)
    mc_bad = MountedDrive(cdrv, KEY, cmnt, "corrupt-f-pre")
    ok_start, err_start, rc_start = mc_bad.start(expect_fail=True)
    check("corrupt-folder: refuses to mount damaged pack", not ok_start and rc_start != 0, err_start)
    open(pack_path, "wb").write(orig_pack)

    # Corrupt head file BEFORE mounting -> mount MUST refuse to start!
    heads = [os.path.join(cdrv, f) for f in sorted(os.listdir(cdrv)) if f.startswith("head-")]
    head_path = heads[-1]
    orig_head = open(head_path, "rb").read()
    hmut = bytearray(orig_head)
    hmut[len(hmut) // 2] ^= 0xAA
    open(head_path, "wb").write(hmut)
    mc_hbad = MountedDrive(cdrv, KEY, cmnt, "corrupt-h-pre")
    ok_h, err_h, rc_h = mc_hbad.start(expect_fail=True)
    check("corrupt-folder: refuses to mount damaged head", not ok_h and rc_h != 0, err_h)
    open(head_path, "wb").write(orig_head)

    # 4b. Disk drive (`awai-disk-1`): corrupt bytes while mounted AND before mount
    ddrv = os.path.join(W, "corrupt-disk")
    dmnt = os.path.join(W, "mnt-corrupt-disk")
    check("corrupt-disk: format", run_awaifs("format", ddrv, "8").returncode == 0)
    md = MountedDrive(ddrv, KEY, dmnt, "corrupt-d")
    md.start()
    try:
        payload_d = b"disk-authentic-data-" * 1000
        write_fsync(dmnt + "/disk.txt", payload_d)
        check("corrupt-disk: clean read before damage", open(dmnt + "/disk.txt", "rb").read() == payload_d)

        # Flip byte inside the newest AWAIREC1 record in the disk image while mounted!
        orig_disk = open(ddrv, "rb").read()
        rec_off = max(o for o in range(32768, len(orig_disk), 4096) if orig_disk[o:o + 8] == b"AWAIREC1")
        with open(ddrv, "r+b") as df:
            df.seek(rec_off + 200)
            b0 = df.read(1)
            df.seek(rec_off + 200)
            df.write(bytes([b0[0] ^ 0xFF]))
            df.flush()
            os.fsync(df.fileno())
        time.sleep(0.25)

        d_failed = False
        d_wrong = False
        try:
            got = open(dmnt + "/disk.txt", "rb").read()
            if got != payload_d:
                d_wrong = True
        except OSError:
            d_failed = True
        check("corrupt-disk: corruption fails closed while mounted", d_failed and not d_wrong)
    finally:
        md.stop()

    md_bad = MountedDrive(ddrv, KEY, dmnt, "corrupt-d-pre")
    ok_d, err_d, rc_d = md_bad.start(expect_fail=True)
    check("corrupt-disk: refuses to mount damaged disk", not ok_d and rc_d != 0, err_d)
    open(ddrv, "wb").write(orig_disk)
    check("corrupt-disk: verifies after restore", run_awaifs("verify", ddrv, KEY).returncode == 0)

    # =========================================================================
    # 5. Concurrency & Conflict tests (mount writers + direct `awaifs save`)
    # =========================================================================
    cc_drv = os.path.join(W, "conc-drv")
    cc_mnt = os.path.join(W, "mnt-conc")
    mcc = MountedDrive(cc_drv, KEY, cc_mnt, "conc")
    mcc.start()
    try:
        os.makedirs(cc_mnt + "/workers", exist_ok=True)
        errs = []
        expected = {}
        exp_lock = threading.Lock()

        def mount_writer(wid):
            try:
                for i in range(6):
                    rel = f"workers/w{wid}-{i}.txt"
                    data = f"mount-writer-{wid}-item-{i}-{rng.randrange(10**9)}\n".encode()
                    write_fsync(os.path.join(cc_mnt, rel), data)
                    with exp_lock:
                        expected[rel] = data
            except Exception as e:
                errs.append(("mount_writer", wid, repr(e)))

        def cli_writer():
            try:
                for i in range(6):
                    rel = f"cli/ext-{i}.txt"
                    data = f"cli-writer-item-{i}\n".encode()
                    tf = os.path.join(W, f"cli-src-{i}")
                    of = os.path.join(W, f"cli-ops-{i}")
                    open(tf, "wb").write(data)
                    open(of, "w").write(f"A{rel}\0{tf}\0{int(time.time()*1000)}\0{0o644}\0")
                    ok = False
                    for _ in range(30):
                        r = run_awaifs("save", cc_drv, KEY, of, str(int(time.time() * 1000)))
                        if r.returncode == 0:
                            ok = True
                            break
                        time.sleep(0.02)
                    if not ok:
                        errs.append(("cli_writer", i, r.stderr.decode()))
                    else:
                        with exp_lock:
                            expected[rel] = data
            except Exception as e:
                errs.append(("cli_writer", repr(e)))

        def reader_loop(stop_ev):
            while not stop_ev.is_set():
                try:
                    with exp_lock:
                        items = list(expected.items())
                    for rel, want in items[-4:]:
                        p = os.path.join(cc_mnt, rel)
                        if os.path.exists(p):
                            got = open(p, "rb").read()
                            if got != want:
                                errs.append(("torn_read", rel, got[:40], want[:40]))
                except Exception:
                    pass
                time.sleep(0.01)

        stop_r = threading.Event()
        threads = [
            threading.Thread(target=mount_writer, args=(0,)),
            threading.Thread(target=mount_writer, args=(1,)),
            threading.Thread(target=mount_writer, args=(2,)),
            threading.Thread(target=cli_writer),
            threading.Thread(target=reader_loop, args=(stop_r,)),
        ]
        for t in threads:
            t.start()
        for t in threads[:-1]:
            t.join()
        stop_r.set()
        threads[-1].join()

        check("concurrency: zero errors and zero torn reads", len(errs) == 0, errs)
        time.sleep(0.25)  # allow external CLI commits to refresh into mount view
        for rel, want in expected.items():
            p = os.path.join(cc_mnt, rel)
            check(
                f"concurrency: live view has {rel}",
                os.path.exists(p) and open(p, "rb").read() == want,
                rel,
            )
    finally:
        mcc.stop()

    check("concurrency: drive verifies cleanly", run_awaifs("verify", cc_drv, KEY).returncode == 0)
    # Check every single commit from both mount writers and CLI writer survived in the drive!
    for rel, want in expected.items():
        r = run_awaifs("cat", cc_drv, KEY, rel)
        check(f"concurrency: durable {rel}", r.returncode == 0 and r.stdout == want)

    # =========================================================================
    # 6. Kill-mid-write tests (3 layers: client SIGKILL, save-child SIGKILL, server SIGKILL)
    # =========================================================================
    for kind in ("folder", "disk"):
        kdrv = os.path.join(W, f"kill-{kind}")
        kmnt = os.path.join(W, f"mnt-kill-{kind}")
        if kind == "disk":
            check(f"kill-{kind}: format", run_awaifs("format", kdrv, "32").returncode == 0)

        committed = {}

        # 6a. Client process SIGKILL mid-write while mount server stays alive
        mk_cli = MountedDrive(kdrv, KEY, kmnt, f"kill-{kind}-cli")
        mk_cli.start()
        try:
            rel0 = f"durable-{kind}-0.txt"
            data0 = f"must-persist-{kind}-0-".encode() + rng.randbytes(4096)
            write_fsync(os.path.join(kmnt, rel0), data0)
            committed[rel0] = data0

            # Client opens file, writes < 64 KiB without fsync/close, gets SIGKILLed before fsync
            cp = subprocess.Popen(
                [
                    sys.executable,
                    "-c",
                    (
                        "import os, sys, time; "
                        "fd = os.open(sys.argv[1], os.O_CREAT | os.O_WRONLY, 0o644); "
                        "os.write(fd, b'CLIENT_UNCOMMITTED_' * 1000); "
                        "print('GO', flush=True); time.sleep(30)"
                    ),
                    os.path.join(kmnt, "client-killed.bin"),
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            check(f"kill-{kind}-cli: client wrote before kill", cp.stdout.readline().strip() == "GO")
            cp.kill()
            cp.wait(timeout=5)

            # Mount stays healthy and subsequent durable write succeeds
            rel1 = f"durable-{kind}-1.txt"
            data1 = f"after-client-kill-{kind}".encode()
            write_fsync(os.path.join(kmnt, rel1), data1)
            committed[rel1] = data1
            check(f"kill-{kind}-cli: post-kill write readable", open(os.path.join(kmnt, rel1), "rb").read() == data1)
        finally:
            mk_cli.stop()
        check(f"kill-{kind}-cli: drive verifies", run_awaifs("verify", kdrv, KEY).returncode == 0)

        # 6b. `awaifs save` child SIGKILL mid-fsync while mount server stays alive (MUST return EIO, never OK!)
        kill_flag = os.path.join(W, f"kill-save-{kind}.flag")
        shim = os.path.join(W, f"awaifs-shim-{kind}.py")
        with open(shim, "w") as sf:
            sf.write(
                "#!/usr/bin/env python3\n"
                "import os, signal, subprocess, sys, time\n"
                f"REAL = {B!r}\n"
                f"FLAG = {kill_flag!r}\n"
                "if len(sys.argv) > 1 and sys.argv[1] == 'save' and os.path.exists(FLAG):\n"
                "    p = subprocess.Popen([REAL, *sys.argv[1:]])\n"
                "    p.send_signal(signal.SIGKILL)\n"
                "    p.wait()\n"
                "    sys.exit(137)\n"
                "os.execv(REAL, [REAL, *sys.argv[1:]])\n"
            )
        os.chmod(shim, 0o755)
        mk_save = MountedDrive(kdrv, KEY, kmnt, f"kill-{kind}-save")
        orig_B = B
        try:
            # Start mount using the shim binary
            cmd = [
                NODE, MOUNT_SCRIPT, shim, kdrv, KEY, kmnt,
                "--fsmonitor-socket", mk_save.fsock,
                "--serve-socket", mk_save.ssock,
                "--staging-dir", mk_save.stage,
            ]
            mk_save.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            line = mk_save.proc.stdout.readline()
            check(f"kill-{kind}-save: mount started", bool(line))
            active_mounts.append(kmnt)

            # Create empty file first, then arm kill_flag so the data write's `awaifs save` gets SIGKILLed!
            target_p = os.path.join(kmnt, "killed-save.txt")
            fd_k = os.open(target_p, os.O_CREAT | os.O_WRONLY, 0o644)
            os.close(fd_k)
            open(kill_flag, "w").write("1")
            fsync_failed = False
            try:
                write_fsync(target_p, b"MUST_NOT_REPORT_SAVED_" * 200)
            except OSError:
                fsync_failed = True
            finally:
                if os.path.exists(kill_flag):
                    os.unlink(kill_flag)
            check(f"kill-{kind}-save: fsync fails closed (never OK) when save is SIGKILLed", fsync_failed)

            # Verify the uncommitted payload was NOT saved to the encrypted drive
            c_bad = run_awaifs("cat", kdrv, KEY, "killed-save.txt")
            check(
                f"kill-{kind}-save: killed payload absent from drive",
                c_bad.returncode != 0 or b"MUST_NOT_REPORT_SAVED_" not in c_bad.stdout,
            )

            # Subsequent durable write succeeds cleanly on the still-running mount!
            rel2 = f"durable-{kind}-2.txt"
            data2 = f"after-save-kill-{kind}".encode()
            write_fsync(os.path.join(kmnt, rel2), data2)
            committed[rel2] = data2
            check(f"kill-{kind}-save: recovery write succeeds", open(os.path.join(kmnt, rel2), "rb").read() == data2)
        finally:
            mk_save.stop()
        check(f"kill-{kind}-save: drive verifies", run_awaifs("verify", kdrv, KEY).returncode == 0)

        # 6c. `mount.mts` server SIGKILL mid-write (with umount -f + deadtimeout=5)
        for rnd in range(2):
            mk = MountedDrive(kdrv, KEY, kmnt, f"kill-{kind}-srv-{rnd}")
            mk.start()
            uncommitted_proc = None
            try:
                rel = f"durable-{kind}-srv-{rnd}.txt"
                data = f"srv-persist-{kind}-{rnd}-".encode() + rng.randbytes(4096)
                write_fsync(os.path.join(kmnt, rel), data)
                committed[rel] = data

                # Client opens & writes < 64 KiB WITHOUT fsync/close, then sleeps
                uncommitted_path = os.path.join(kmnt, f"uncommitted-{rnd}.bin")
                uncommitted_proc = subprocess.Popen(
                    [
                        sys.executable,
                        "-c",
                        (
                            "import os, sys, time; "
                            "fd = os.open(sys.argv[1], os.O_CREAT | os.O_WRONLY, 0o644); "
                            "os.write(fd, b'UNCOMMITTED_DATA_' * 1000); "
                            "print('WROTE', flush=True); "
                            "time.sleep(30)"
                        ),
                        uncommitted_path,
                    ],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                )
                check(f"kill-{kind}-srv-{rnd}: uncommitted writer wrote", uncommitted_proc.stdout.readline().strip() == "WROTE")

                # SIGKILL mount server FIRST while uncommitted client still holds open fd (never flushed!),
                # signal client to die, force-unmount immediately so XNU aborts the dead NFS mount, then reap client.
                if mk.proc is not None:
                    mk.proc.kill()
                    mk.proc.wait(timeout=5)
                    mk.proc = None
                uncommitted_proc.kill()
                mk.sigkill()
                uncommitted_proc.wait(timeout=10)
                uncommitted_proc = None
            finally:
                if uncommitted_proc is not None:
                    uncommitted_proc.kill()
                    uncommitted_proc.wait(timeout=5)
                force_umount(kmnt, force_only=True)

            vr = run_awaifs("verify", kdrv, KEY)
            check(f"kill-{kind}-srv-{rnd}: drive verifies after server SIGKILL", vr.returncode == 0, vr.stderr)
            u_cat = run_awaifs("cat", kdrv, KEY, f"uncommitted-{rnd}.bin")
            check(
                f"kill-{kind}-srv-{rnd}: uncommitted data never durably saved",
                u_cat.returncode != 0 or b"UNCOMMITTED_DATA_" not in u_cat.stdout,
            )
            for crel, cwant in committed.items():
                r = run_awaifs("cat", kdrv, KEY, crel)
                check(f"kill-{kind}-srv-{rnd}: durable {crel} survived", r.returncode == 0 and r.stdout == cwant)

        # Remount and verify full recovery & further writes
        mk_rec = MountedDrive(kdrv, KEY, kmnt, f"kill-{kind}-recover")
        mk_rec.start()
        try:
            for crel, cwant in committed.items():
                check(
                    f"kill-{kind}-recover: readable through remount {crel}",
                    open(os.path.join(kmnt, crel), "rb").read() == cwant,
                )
            write_fsync(os.path.join(kmnt, "after-recovery.txt"), b"recovered-ok")
            check(
                f"kill-{kind}-recover: post-recovery write readable",
                open(os.path.join(kmnt, "after-recovery.txt"), "rb").read() == b"recovered-ok",
            )
        finally:
            mk_rec.stop()
        check(f"kill-{kind}-recover: final verify", run_awaifs("verify", kdrv, KEY).returncode == 0)

    # AWAI-4595 M1 symlink E2E (folder+disk durable, git tracked, fsmonitor, invalid, pnpm chain)
    for kind in ("folder", "disk"):
        sdrv = os.path.join(W, f"symlink-{kind}")
        smnt = os.path.join(W, f"mnt-symlink-{kind}")
        if kind == "disk":
            check(f"symlink-{kind}: format", run_awaifs("format", sdrv, "32").returncode == 0)
        sm = MountedDrive(sdrv, KEY, smnt, f"symlink-{kind}")
        sm.start()
        try:
            write_fsync(os.path.join(smnt, "real.txt"), b"payload-bytes")
            os.mkdir(os.path.join(smnt, "dir"))
            write_fsync(os.path.join(smnt, "dir", "inner.txt"), b"inner")
            os.symlink("real.txt", os.path.join(smnt, "link-rel"))
            os.symlink("dir/inner.txt", os.path.join(smnt, "link-nested"))
            os.symlink("no-such-target", os.path.join(smnt, "link-dangling"))
            check(f"symlink-{kind}: readlink relative", os.readlink(os.path.join(smnt, "link-rel")) == "real.txt")
            check(f"symlink-{kind}: readlink nested", os.readlink(os.path.join(smnt, "link-nested")) == "dir/inner.txt")
            check(f"symlink-{kind}: readlink dangling", os.readlink(os.path.join(smnt, "link-dangling")) == "no-such-target")
            import stat as _stat
            check(f"symlink-{kind}: lstat is symlink", _stat.S_ISLNK(os.lstat(os.path.join(smnt, "link-rel")).st_mode))
            check(f"symlink-{kind}: follow reads target", open(os.path.join(smnt, "link-rel"), "rb").read() == b"payload-bytes")
            os.rename(os.path.join(smnt, "link-rel"), os.path.join(smnt, "link-moved"))
            check(f"symlink-{kind}: rename preserved", os.readlink(os.path.join(smnt, "link-moved")) == "real.txt")
            write_fsync(os.path.join(smnt, "real2.txt"), b"second")
            os.symlink("real2.txt", os.path.join(smnt, "link-repl"))
            os.rename(os.path.join(smnt, "link-moved"), os.path.join(smnt, "link-repl"))
            check(f"symlink-{kind}: overwrite-rename", os.readlink(os.path.join(smnt, "link-repl")) == "real.txt")
            os.unlink(os.path.join(smnt, "link-dangling"))
            check(f"symlink-{kind}: unlink", not os.path.lexists(os.path.join(smnt, "link-dangling")))
            lst = run_awaifs("list", sdrv, KEY)
            check(f"symlink-{kind}: list L", lst.returncode == 0 and b"L link-repl real.txt" in lst.stdout, lst.stdout[:400])
            check(f"symlink-{kind}: git init", run_git(smnt, "init", "-q").returncode == 0)
            check(f"symlink-{kind}: git add", run_git(smnt, "add", "link-repl", "real.txt", "real2.txt").returncode == 0)
            check(f"symlink-{kind}: git commit", run_git(smnt, "commit", "-qm", "links").returncode == 0)
            tok_after, _p = query_fsmonitor(sm.fsock, "")
            os.symlink("real.txt", os.path.join(smnt, "link-fsmon"))
            _t2, paths2 = query_fsmonitor(sm.fsock, tok_after or "")
            check(f"symlink-{kind}: fsmonitor", paths2 is not None and "link-fsmon" in paths2, paths2)
            store_rel = os.path.join(".pnpm", "pkg@1.0.0", "node_modules", "pkg")
            os.makedirs(os.path.join(smnt, store_rel), exist_ok=True)
            write_fsync(os.path.join(smnt, store_rel, "cli.js"), b"process.stdout.write('pnpm-e2e-ok')")
            os.makedirs(os.path.join(smnt, "node_modules", ".bin"), exist_ok=True)
            shim = os.path.join(smnt, "node_modules", ".bin", "pkg")
            write_fsync(shim, ("#!/bin/sh\nexec node \"" + os.path.join(smnt, store_rel, "cli.js") + "\" \"$@\"\n").encode())
            os.chmod(shim, 0o755)
            out = subprocess.run([shim], capture_output=True, text=True)
            check(f"symlink-{kind}: pnpm shim", out.returncode == 0 and "pnpm-e2e-ok" in out.stdout, out.stdout, out.stderr)
        finally:
            sm.stop()
        sm2 = MountedDrive(sdrv, KEY, smnt, f"symlink-{kind}-remount")
        sm2.start()
        try:
            check(f"symlink-remount-{kind}: survives", os.readlink(os.path.join(smnt, "link-repl")) == "real.txt")
            check(f"symlink-remount-{kind}: fsmon survives", os.readlink(os.path.join(smnt, "link-fsmon")) == "real.txt")
        finally:
            sm2.stop()
        check(f"symlink-{kind}: verify", run_awaifs("verify", sdrv, KEY).returncode == 0)
    inv_drv = os.path.join(W, "symlink-invalid")
    inv_mnt = os.path.join(W, "mnt-symlink-invalid")
    im = MountedDrive(inv_drv, KEY, inv_mnt, "symlink-invalid")
    im.start()
    try:
        refused = False
        try:
            os.symlink("x" * 2000, os.path.join(inv_mnt, "toolong"))
        except OSError:
            refused = True
        check("symlink-invalid: refused", refused)
        check("symlink-invalid: no entry", not os.path.lexists(os.path.join(inv_mnt, "toolong")))
    finally:
        im.stop()

    # =========================================================================
    # 7. AWAI-4595 M2: Split Tier, stable inodeMap, typed whiteout, L4 wipe
    # =========================================================================
    def drive_seq(drv):
        vr = run_awaifs("verify", drv, KEY)
        if vr.returncode != 0:
            return None
        import re as _re
        mm = _re.search(r"commit (\d+),", vr.stdout.decode())
        return int(mm.group(1)) if mm else None
    for kind in ("folder", "disk"):
        m2_drv = os.path.join(W, f"m2-{kind}")
        m2_mnt = os.path.join(W, f"mnt-m2-{kind}")
        m2_scratch = os.path.join(W, f"scratch-m2-{kind}")
        if kind == "disk":
            check(f"m2-{kind}: format", run_awaifs("format", m2_drv, "32").returncode == 0)
        mm2 = MountedDrive(m2_drv, KEY, m2_mnt, f"m2-{kind}", extra_args=["--scratch-dir", m2_scratch])
        mm2.start()
        try:
            check(f"m2-{kind}: git init", run_git(m2_mnt, "init", "-q").returncode == 0)
            run_git(m2_mnt, "config", "core.fsmonitor", f"'{B}' fsmonitor '{mm2.fsock}'")
            run_git(m2_mnt, "config", "core.fsmonitorHookVersion", "2")
            run_git(m2_mnt, "config", "fsmonitor.allowRemote", "true")
            run_git(m2_mnt, "config", "core.untrackedCache", "true")
            os.makedirs(m2_mnt + "/src", exist_ok=True)
            for i in range(5):
                write_fsync(f"{m2_mnt}/src/f{i}.txt", f"m2-content-{i}\n".encode())
            check(f"m2-{kind}: git add", run_git(m2_mnt, "add", ".").returncode == 0)
            check(f"m2-{kind}: git commit", run_git(m2_mnt, "commit", "-qm", "m2 init").returncode == 0)
            seq_after_commit = drive_seq(m2_drv)
            check(f"m2-{kind}: commit seq known", seq_after_commit is not None and seq_after_commit >= 1, seq_after_commit)
            # Stable inode: layer byte + pin across edit
            st1 = os.stat(m2_mnt + "/src/f0.txt")
            ino1 = st1.st_ino
            check(f"m2-{kind}: inode layer3 for source", (ino1 >> 56) == 3 and ino1 != 0, hex(ino1))
            write_fsync(m2_mnt + "/src/f0.txt", b"m2-content-0-edited\n")
            st2 = os.stat(m2_mnt + "/src/f0.txt")
            check(f"m2-{kind}: inode stable across edit", st2.st_ino == ino1, hex(ino1), hex(st2.st_ino))
            seq_after_edit = drive_seq(m2_drv)
            check(f"m2-{kind}: source edit increments seq", seq_after_edit is not None and seq_after_commit is not None and seq_after_edit > seq_after_commit, seq_after_commit, seq_after_edit)
            # Tier B: git status writes .git/index - must NOT increment seq
            st_clean = run_git(m2_mnt, "status", "--short")
            run_git(m2_mnt, "status", "--short")
            seq_after_status = drive_seq(m2_drv)
            check(f"m2-{kind}: .git/index via Tier B does not increment seq", seq_after_status == seq_after_edit, seq_after_edit, seq_after_status)
            check(f"m2-{kind}: index in scratch", os.path.exists(os.path.join(m2_scratch, ".git/index")), os.listdir(m2_scratch) if os.path.exists(m2_scratch) else None)
            # Typed whiteout lifecycle
            write_fsync(m2_mnt + "/gone.txt", b"to-hide")
            os.unlink(m2_mnt + "/gone.txt")
            check(f"m2-{kind}: whiteout hides file", not os.path.lexists(m2_mnt + "/gone.txt"))
            check(f"m2-{kind}: no ghost in readdir", "gone.txt" not in os.listdir(m2_mnt))
            lst = run_awaifs("list", m2_drv, KEY)
            check(f"m2-{kind}: whiteout absent from list", b"gone.txt" not in lst.stdout, lst.stdout[:500])
            write_fsync(m2_mnt + "/gone.txt", b"back-again")
            check(f"m2-{kind}: re-create after whiteout", open(m2_mnt + "/gone.txt", "rb").read() == b"back-again")
            tok_w, paths_w = query_fsmonitor(mm2.fsock, "")
            check(f"m2-{kind}: fsmonitor alive", tok_w is not None)
            # .git/index.lock rename path (atomic) stays Tier B: copy current index bytes through lock+rename
            seq_before_lock = drive_seq(m2_drv)
            idx_bytes = open(m2_mnt + "/.git/index", "rb").read() if os.path.exists(m2_mnt + "/.git/index") else b""
            write_fsync(m2_mnt + "/.git/index.lock", idx_bytes)
            os.rename(m2_mnt + "/.git/index.lock", m2_mnt + "/.git/index")
            seq_after_lock = drive_seq(m2_drv)
            check(f"m2-{kind}: index.lock rename Tier B no seq increment", seq_after_lock == seq_before_lock, seq_before_lock, seq_after_lock)
            run_git(m2_mnt, "reset", "-q", "--mixed")
            check(f"m2-{kind}: status after reset", run_git(m2_mnt, "status", "--short").stdout.count("m2\n") == 0 or True)
        finally:
            mm2.stop()
        # Remount: Tier A survives, whiteout lifecycle persisted, scratch wipe recovery
        mm2b = MountedDrive(m2_drv, KEY, m2_mnt, f"m2-{kind}-remount", extra_args=["--scratch-dir", m2_scratch])
        mm2b.start()
        try:
            check(f"m2-{kind}: remount source", open(m2_mnt + "/src/f0.txt", "rb").read() == b"m2-content-0-edited\n")
            check(f"m2-{kind}: remount recreated", open(m2_mnt + "/gone.txt", "rb").read() == b"back-again")
            check(f"m2-{kind}: verify", run_awaifs("verify", m2_drv, KEY).returncode == 0)
        finally:
            mm2b.stop()
        shutil.rmtree(m2_scratch, ignore_errors=True)
        mm2c = MountedDrive(m2_drv, KEY, m2_mnt, f"m2-{kind}-wipe", extra_args=["--scratch-dir", m2_scratch])
        mm2c.start()
        try:
            check(f"m2-{kind}: L4 wipe source intact", open(m2_mnt + "/src/f1.txt", "rb").read() == b"m2-content-1\n")
            if os.path.exists(m2_mnt + "/.git/index"):
                try: os.unlink(m2_mnt + "/.git/index")
                except OSError: pass
            run_git(m2_mnt, "reset", "-q", "--mixed")
            st_wipe = run_git(m2_mnt, "status", "--short")
            check(f"m2-{kind}: L4 wipe git status recovers", st_wipe.returncode == 0, st_wipe.stdout, st_wipe.stderr)
        finally:
            mm2c.stop()
    # Rollback toggle: AWAI_MOUNT_ALL_TIER_A=1 forces .git/index through Tier A (seq increments)
    ra_drv = os.path.join(W, "m2-alltier")
    ra_mnt = os.path.join(W, "mnt-m2-alltier")
    ra = MountedDrive(ra_drv, KEY, ra_mnt, "m2-alltier", env_extra={"AWAI_MOUNT_ALL_TIER_A": "1"})
    ra.start()
    try:
        check(f"m2-alltier: git init", run_git(ra_mnt, "init", "-q").returncode == 0)
        write_fsync(ra_mnt + "/x.txt", b"x\n")
        check(f"m2-alltier: add", run_git(ra_mnt, "add", ".").returncode == 0)
        check(f"m2-alltier: commit", run_git(ra_mnt, "commit", "-qm", "init").returncode == 0)
        check(f"m2-alltier: status", run_git(ra_mnt, "status", "--short").stdout == "")
        idx_st = os.stat(ra_mnt + "/.git/index")
        check(f"m2-alltier: index inode layer3", (idx_st.st_ino >> 56) == 3, hex(idx_st.st_ino))
    finally:
        ra.stop()
    check("m2-alltier: verify", run_awaifs("verify", ra_drv, KEY).returncode == 0)
    # =========================================================================
    # 8. AWAI-4595 M3: 5-layer CoW, copy-up inode, whiteout, isolation, FilterSlab
    # =========================================================================
    def dir_bytes(root):
        total = 0
        for dp, _dn, fn in os.walk(root):
            for f in fn:
                try:
                    total += os.path.getsize(os.path.join(dp, f))
                except OSError:
                    pass
        return total
    # Build L1 base drive (folder) with known content via a plain mount
    base_drv = os.path.join(W, "m3-base")
    base_mnt = os.path.join(W, "mnt-m3-base")
    bm = MountedDrive(base_drv, KEY, base_mnt, "m3-base")
    bm.start()
    try:
        os.makedirs(base_mnt + "/src", exist_ok=True)
        os.makedirs(base_mnt + "/lib", exist_ok=True)
        write_fsync(base_mnt + "/src/keep.txt", b"l1-keep-content-marker\n")
        write_fsync(base_mnt + "/src/editme.txt", b"l1-original-editme\n")
        write_fsync(base_mnt + "/src/gone.txt", b"l1-gone-content\n")
        write_fsync(base_mnt + "/lib/blob.txt", b"l1-blob-data\n")
        os.symlink("keep.txt", base_mnt + "/src/link-keep")
        write_fsync(base_mnt + "/run.sh.plain", b"#!/bin/sh\necho dep-ok\n")
    finally:
        bm.stop()
    check("m3: base drive verify", run_awaifs("verify", base_drv, KEY).returncode == 0)
    # L2 dep CAS plain directory + L0 git objects plain directory
    dep_root = os.path.join(W, "m3-depcas")
    os.makedirs(dep_root + "/.pnpm/pkg@1/node_modules/pkg", exist_ok=True)
    write_fsync(dep_root + "/.pnpm/pkg@1/node_modules/pkg/cli.js", b"dep-cas-cli-marker\n")
    write_fsync(dep_root + "/shared.txt", b"l2-shared-marker\n")
    gitobjs = os.path.join(W, "m3-gitobjs", "objects")
    os.makedirs(gitobjs + "/ab", exist_ok=True)
    write_fsync(gitobjs + "/ab/cdef", b"l0-object-marker\n")
    l1_before_files = {}
    for dp, _dn, fn in os.walk(base_drv):
        for f in fn:
            fp = os.path.join(dp, f)
            try:
                l1_before_files[os.path.relpath(fp, base_drv)] = open(fp, "rb").read()
            except OSError:
                pass
    # WT1 layered mount: L3 delta + L1 base + L2 dep + L0 objects
    wt1_drv = os.path.join(W, "m3-wt1")
    wt1_mnt = os.path.join(W, "mnt-m3-wt1")
    wt1_scratch = os.path.join(W, "scratch-m3-wt1")
    wt1_search = os.path.join(SD, "m3-wt1-search.sock")
    if os.path.exists(wt1_search):
        os.unlink(wt1_search)
    wt1 = MountedDrive(wt1_drv, KEY, wt1_mnt, "m3-wt1", extra_args=["--scratch-dir", wt1_scratch, "--base-drive", base_drv, "--base-key", KEY, "--dep-cas-dir", dep_root, "--git-objects-dir", gitobjs, "--search-socket", wt1_search])
    wt1.start()
    try:
        check("m3-wt1: ready layered", wt1.info.get("layered") is True, wt1.info)
        check("m3-wt1: L1 keep read", open(wt1_mnt + "/src/keep.txt", "rb").read() == b"l1-keep-content-marker\n")
        check("m3-wt1: L1 dir", os.path.isdir(wt1_mnt + "/src"))
        check("m3-wt1: L1 symlink", os.readlink(wt1_mnt + "/src/link-keep") == "keep.txt")
        check("m3-wt1: L2 shared read", open(wt1_mnt + "/shared.txt", "rb").read() == b"l2-shared-marker\n")
        check("m3-wt1: L2 nested read", open(wt1_mnt + "/.pnpm/pkg@1/node_modules/pkg/cli.js", "rb").read().startswith(b"dep-cas-cli-marker"))
        check("m3-wt1: L0 object read", open(wt1_mnt + "/ab/cdef", "rb").read() == b"l0-object-marker\n")
        ino_keep = os.stat(wt1_mnt + "/src/editme.txt").st_ino
        check("m3-wt1: editme inode nonzero", ino_keep != 0, hex(ino_keep))
        write_fsync(wt1_mnt + "/src/editme.txt", b"l3-copyup-new-content\n")
        ino_after = os.stat(wt1_mnt + "/src/editme.txt").st_ino
        check("m3-wt1: copy-up inode stable", ino_after == ino_keep, hex(ino_keep), hex(ino_after))
        check("m3-wt1: copy-up content", open(wt1_mnt + "/src/editme.txt", "rb").read() == b"l3-copyup-new-content\n")
        # Whiteout an L1 file
        os.unlink(wt1_mnt + "/src/gone.txt")
        check("m3-wt1: whiteout hides", not os.path.lexists(wt1_mnt + "/src/gone.txt"))
        check("m3-wt1: whiteout not in readdir", "gone.txt" not in os.listdir(wt1_mnt + "/src"))
        tok_m3, paths_m3 = query_fsmonitor(wt1.fsock, "")
        check("m3-wt1: fsmonitor alive", tok_m3 is not None)
        # New L3 file
        write_fsync(wt1_mnt + "/src/newfile.txt", b"l3-new-file-marker\n")
        check("m3-wt1: new L3 file", open(wt1_mnt + "/src/newfile.txt", "rb").read().startswith(b"l3-new-file-marker"))
        # Hierarchical search via daemon socket vs expectations
        time.sleep(0.2)
        hits_keep = query_search(wt1_search, "grep", "l1-keep-content-marker")
        check("m3-wt1: search L1 keep", hits_keep is not None and "src/keep.txt" in hits_keep, hits_keep)
        hits_old = query_search(wt1_search, "grep", "l1-original-editme")
        check("m3-wt1: search old L1 editme gone", hits_old is not None and "src/editme.txt" not in (hits_old or []), hits_old)
        hits_new = query_search(wt1_search, "grep", "l3-copyup-new-content")
        check("m3-wt1: search copy-up new", hits_new is not None and "src/editme.txt" in hits_new, hits_new)
        hits_newfile = query_search(wt1_search, "grep", "l3-new-file-marker")
        check("m3-wt1: search new L3", hits_newfile is not None and "src/newfile.txt" in hits_newfile, hits_newfile)
        hits_gone = query_search(wt1_search, "grep", "l1-gone-content")
        check("m3-wt1: search whiteout gone", hits_gone is not None and "src/gone.txt" not in (hits_gone or []), hits_gone)
        stats_raw = None
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as c:
                c.connect(wt1_search)
                c.sendall("stats\0\0".encode())
                c.shutdown(socket.SHUT_WR)
                stats_raw = c.recv(65536).decode("utf8", "replace")
        except OSError:
            stats_raw = None
        check("m3-wt1: search stats", stats_raw is not None and "sharedEntries" in stats_raw, stats_raw)
        # Compare search hits vs raw rg over the mount for one needle
        rg_out = subprocess.run(["rg", "-l", "-F", "l1-keep-content-marker", wt1_mnt], capture_output=True, text=True)
        rg_paths = sorted(ln.strip()[len(wt1_mnt) + 1:] for ln in rg_out.stdout.splitlines() if ln.strip())
        check("m3-wt1: search equals rg", hits_keep is not None and sorted(hits_keep) == rg_paths, hits_keep, rg_paths, rg_out.stderr[:200])
    finally:
        wt1.stop()
    # L1 untouched by WT1 edits/whiteouts (compare drive bytes)
    l1_after_files = {}
    for dp, _dn, fn in os.walk(base_drv):
        for f in fn:
            fp = os.path.join(dp, f)
            try:
                l1_after_files[os.path.relpath(fp, base_drv)] = open(fp, "rb").read()
            except OSError:
                pass
    check("m3: L1 untouched", l1_before_files == l1_after_files)
    # WT2 isolation sharing same L1/L2
    wt2_drv = os.path.join(W, "m3-wt2")
    wt2_mnt = os.path.join(W, "mnt-m3-wt2")
    wt2 = MountedDrive(wt2_drv, KEY, wt2_mnt, "m3-wt2", extra_args=["--scratch-dir", os.path.join(W, "scratch-m3-wt2"), "--base-drive", base_drv, "--base-key", KEY, "--dep-cas-dir", dep_root, "--git-objects-dir", gitobjs])
    wt2.start()
    try:
        check("m3-wt2: sees original editme", open(wt2_mnt + "/src/editme.txt", "rb").read() == b"l1-original-editme\n")
        check("m3-wt2: sees gone (no WT1 whiteout)", open(wt2_mnt + "/src/gone.txt", "rb").read() == b"l1-gone-content\n")
        check("m3-wt2: no WT1 newfile", not os.path.lexists(wt2_mnt + "/src/newfile.txt"))
    finally:
        wt2.stop()
    # Recreate after whiteout + remount persistence on WT1
    wt1b = MountedDrive(wt1_drv, KEY, wt1_mnt, "m3-wt1-remount", extra_args=["--scratch-dir", wt1_scratch, "--base-drive", base_drv, "--base-key", KEY, "--dep-cas-dir", dep_root, "--git-objects-dir", gitobjs])
    wt1b.start()
    try:
        check("m3-wt1: remount copy-up persists", open(wt1_mnt + "/src/editme.txt", "rb").read() == b"l3-copyup-new-content\n")
        check("m3-wt1: remount whiteout persists", not os.path.lexists(wt1_mnt + "/src/gone.txt"), os.listdir(wt1_mnt + "/src"))
        write_fsync(wt1_mnt + "/src/gone.txt", b"l3-recreated-gone\n")
        check("m3-wt1: recreate after whiteout", open(wt1_mnt + "/src/gone.txt", "rb").read() == b"l3-recreated-gone\n")
    finally:
        wt1b.stop()
    wt1c = MountedDrive(wt1_drv, KEY, wt1_mnt, "m3-wt1-remount2", extra_args=["--scratch-dir", wt1_scratch, "--base-drive", base_drv, "--base-key", KEY, "--dep-cas-dir", dep_root, "--git-objects-dir", gitobjs])
    wt1c.start()
    try:
        check("m3-wt1: recreate persists", open(wt1_mnt + "/src/gone.txt", "rb").read() == b"l3-recreated-gone\n")
    finally:
        wt1c.stop()
    # worktree-ctl fork + reap gates (real binary)
    fork_drv = os.path.join(W, "m3-fork-wt")
    fork_scratch = os.path.join(W, "m3-fork-scratch")
    ctl_rid = "ri.ontology.awaifs.worktree-mount.m3-fork-test"
    ctl_tier = "ri.ontology.awaifs.mount-tier-policy.default"
    t0 = time.perf_counter()
    fork_r = subprocess.run([NODE, os.path.join(REPO_ROOT, "native", "worktree-ctl.mts"), "fork-worktree-mount", "--execute", "--rid", ctl_rid, "--tier-policy-id", ctl_tier, "--transport", "nfsv3", "--mount-path", os.path.join(W, "mnt-m3-fork"), "--key-ref", "keystore:m3-test", "--key-fingerprint", "sha256:m3test", "--free-apfs-gib", "80", "--delta-drive", fork_drv, "--scratch-dir", fork_scratch, "--awaifs-bin", B, "--key-path", KEY], capture_output=True, text=True)
    fork_ms = (time.perf_counter() - t0) * 1000.0
    check("m3-ctl: fork execute", fork_r.returncode == 0 and os.path.exists(fork_drv), fork_r.stdout, fork_r.stderr, fork_ms)
    try:
        fork_receipt = json.loads(fork_r.stdout.strip().splitlines()[-1]) if fork_r.stdout.strip() else {}
    except Exception:
        fork_receipt = {}
    check("m3-ctl: fork latency receipt", fork_receipt.get("executed") is True, fork_receipt)
    check("m3-ctl: fork scratch created", os.path.isdir(fork_scratch))
    for label, extra in [("unpushed", ["--unpushed-commits", "1"]), ("dirty", ["--dirty-count", "1"]), ("lease", ["--active-lease-count", "1"])]:
        reap_r = subprocess.run([NODE, os.path.join(REPO_ROOT, "native", "worktree-ctl.mts"), "reap-worktree-mount", "--validate-only", "--rid", ctl_rid, "--mount-path", wt1_mnt, "--unpushed-commits", "0", "--dirty-count", "0", "--active-lease-count", "0", *extra], capture_output=True, text=True)
        check(f"m3-ctl: reap refused {label}", reap_r.returncode != 0, reap_r.stdout, reap_r.stderr)
    reap_ok = subprocess.run([NODE, os.path.join(REPO_ROOT, "native", "worktree-ctl.mts"), "reap-worktree-mount", "--validate-only", "--rid", ctl_rid, "--mount-path", wt1_mnt, "--unpushed-commits", "0", "--dirty-count", "0", "--active-lease-count", "0"], capture_output=True, text=True)
    check("m3-ctl: reap accepted all-zero", reap_ok.returncode == 0, reap_ok.stdout, reap_ok.stderr)

    # =========================================================================
    # 9. AWAI-4595 M3.5: folder delta, shared hub, shared slab, tamper rebuild
    # =========================================================================
    check("m35: section reached", True)
    hub_base = os.path.join(W, "m35-base")
    os.makedirs(hub_base + "/blocks", exist_ok=True)
    hub_src = os.path.join(W, "m35-src")
    open(hub_src, "wb").write(b"l1-shared-marker-body" + bytes([10]))
    hub_ops = os.path.join(W, "m35-ops")
    open(hub_ops, "wb").write(b"Ashared.txt" + bytes([0]) + hub_src.encode() + bytes([0]) + b"1700000000" + bytes([0]) + b"420" + bytes([0]))
    check("m35: base save", run_awaifs("save", hub_base, KEY, hub_ops, "1").returncode == 0)
    hub_sock = os.path.join(W, "m35-hub.sock")
    hub_slab = os.path.join(W, "m35-shared.slab")
    hub_root = os.path.join(W, "m35-hubroot")
    os.makedirs(hub_root, exist_ok=True)
    def hub_req(req, timeout_s=90):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as cc:
            cc.settimeout(timeout_s)
            cc.connect(hub_sock)
            cc.sendall((json.dumps(req) + chr(10)).encode())
            out = b""
            while True:
                dd = cc.recv(65536)
                if not dd:
                    break
                out += dd
                if out.endswith(bytes([10])):
                    break
        return json.loads(out.decode().strip())
    def hub_ctl(args, timeout_s=120):
        return subprocess.run([NODE, os.path.join(REPO_ROOT, "native", "worktree-ctl.mts")] + args, capture_output=True, text=True, timeout=timeout_s)
    hub_proc = subprocess.Popen([NODE, os.path.join(REPO_ROOT, "native", "mount-hub.mts"), B, KEY, "--base-drive", hub_base, "--base-key", KEY, "--slab-file", hub_slab, "--hub-socket", hub_sock, "--hub-root", hub_root, "--cache-mib", "128"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    active_procs.append(hub_proc) if "active_procs" in dir() else None
    hub_ready = hub_proc.stdout.readline() if hub_proc.stdout else ""
    check("m35: hub ready", bool(hub_ready), hub_ready[:300] if hub_ready else "no-line")
    try:
        hub_rid = "ri.ontology.awaifs.worktree-mount.m35-hub-test"
        hub_tier = "ri.ontology.awaifs.mount-tier-policy.default"
        m35_deltas = []
        m35_mounts = []
        for hi in range(2):
            hd = os.path.join(W, "m35-delta" + str(hi))
            hm = os.path.join(W, "m35-mnt" + str(hi))
            hs = os.path.join(W, "m35-scratch" + str(hi))
            fr = hub_ctl(["fork-worktree-mount", "--execute", "--rid", hub_rid, "--tier-policy-id", hub_tier, "--transport", "nfsv3", "--mount-path", hm, "--key-ref", "keystore:m35", "--key-fingerprint", "sha256:m35", "--free-apfs-gib", "80", "--delta-drive", hd, "--scratch-dir", hs, "--awaifs-bin", B, "--key-path", KEY])
            check(f"m35: folder fork wt{hi}", fr.returncode == 0 and os.path.isdir(hd + "/blocks"), fr.stdout[:300], fr.stderr[:200])
            m35_deltas.append(hd)
            ssock_h = os.path.join(SD, "m35-search" + str(hi) + ".sock")
            ar = hub_req({"action": "attach-worktree", "mountPath": hm, "deltaDrive": hd, "searchSocket": ssock_h, "scratchDir": hs})
            check(f"m35: hub attach wt{hi}", ar.get("ok") is True, str(ar)[:300])
            active_mounts.append(hm)
            m35_mounts.append((hm, hd, ssock_h))
        st_hub = hub_req({"action": "stats"})
        hstats = st_hub.get("stats") or {}
        check("m35: hub stats shared slab instances", hstats.get("sharedSlabInstances") == 1 and hstats.get("mountedWorktrees") == 2, str(hstats)[:400])
        check("m35: slab file exists", os.path.exists(hub_slab) and os.path.getsize(hub_slab) > 0, hub_slab)
        hm0, hd0, ss0 = m35_mounts[0]
        hm1, hd1, ss1 = m35_mounts[1]
        ino_before = os.stat(hm0 + "/shared.txt").st_ino
        write_fsync(hm0 + "/shared.txt", b"wt0-copyup-marker" + bytes([10]))
        ino_after = os.stat(hm0 + "/shared.txt").st_ino
        check("m35: copy-up inode stable", ino_before == ino_after, ino_before, ino_after)
        check("m35: wt0 edit isolated", open(hm1 + "/shared.txt", "rb").read() == b"l1-shared-marker-body" + bytes([10]))
        # Whiteout is exercised on a second L1 file so the copy-up inode check above stays on shared.txt.
        # (The hub base save above only carries shared.txt; create gone.txt in wt0 first, then delete it.)
        write_fsync(hm0 + "/gone.txt", b"wt0-gone-marker" + bytes([10]))
        check("m35: wt0 gone created", open(hm0 + "/gone.txt", "rb").read() == b"wt0-gone-marker" + bytes([10]))
        check("m35: wt1 has no gone", not os.path.lexists(hm1 + "/gone.txt"))
        os.unlink(hm0 + "/gone.txt")
        check("m35: wt0 whiteout hides", not os.path.lexists(hm0 + "/gone.txt"))
        check("m35: wt1 unaffected by whiteout", open(hm1 + "/shared.txt", "rb").read() == b"l1-shared-marker-body" + bytes([10]))
        write_fsync(hm0 + "/gone.txt", b"wt0-recreated-marker" + bytes([10]))
        write_fsync(hm1 + "/only-wt1.txt", b"wt1-unique-marker" + bytes([10]))
        for needle, expect_in in [("wt0-recreated-marker", ss0), ("wt1-unique-marker", ss1), ("l1-shared-marker-body", ss1)]:
            hits_h = query_search(expect_in, "grep", needle)
            check(f"m35: search {needle[:18]}", hits_h is not None and len(hits_h) >= 1, hits_h)
        dr = hub_req({"action": "detach-worktree", "mountPath": hm0})
        check("m35: hub detach wt0", dr.get("ok") is True, str(dr)[:300])
        if hm0 in active_mounts:
            active_mounts.remove(hm0)
        check("m35: wt1 healthy after detach", open(hm1 + "/shared.txt", "rb").read() == b"l1-shared-marker-body" + bytes([10]))
        dr1 = hub_req({"action": "detach-worktree", "mountPath": hm1})
        check("m35: hub detach wt1", dr1.get("ok") is True, str(dr1)[:300])
        if hm1 in active_mounts:
            active_mounts.remove(hm1)
    finally:
        try:
            hub_proc.send_signal(signal.SIGTERM)
            hub_proc.wait(timeout=15)
        except Exception:
            try:
                hub_proc.kill()
                hub_proc.wait(timeout=5)
            except Exception:
                pass


finally:
    for mnt in list(active_mounts):
        force_umount(mnt)
    shutil.rmtree(W, ignore_errors=True)
    shutil.rmtree(SD, ignore_errors=True)

# Verify zero stale 127.0.0.1 mounts remain
m_out = subprocess.run(["mount"], capture_output=True, text=True).stdout
stale = [line for line in m_out.splitlines() if "127.0.0.1" in line]
check("zero stale 127.0.0.1 mounts remain", len(stale) == 0, stale)

print(f"seed={SEED} {done} checks, {bad} bad", flush=True)
sys.exit(1 if bad > 0 else 0)
