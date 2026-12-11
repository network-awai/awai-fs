#!/usr/bin/env python3
"""AWAI-4415: Measure awai-disk-1 restore time breakdown (before vs after) and compare against APFS.

  bench/restore_speed.py AWAIFS-AFTER NEW-DIR RUNS OUT.jsonl [--before AWAIFS-BEFORE] [--before-prof AWAIFS-BEFORE-PROF] [--apfs]

Creates the exact AWAI-4414 synthetic datasets (seed 1):
  - text : 16 files x 4 MiB = 64 MiB of compressible words
  - big  : 1 file x 64 MiB of random incompressible bytes
  - small: 10,000 files x 4 KiB of random bytes (optional with --small)

Measures 1 warmup + RUNS measured passes (alternating order), checking byte-for-byte equivalence
with `diff -rq`, reporting median, range, and CV%, and writing every sample as JSONL.
"""
import argparse, fcntl, json, os, random, shutil, statistics, subprocess, sys, time


def run(*a, stdin=None, env=None):
    return subprocess.run(a, check=True, capture_output=True, input=stdin, env=env)


def flush(path):
    os.sync()
    f = os.open(path, os.O_RDONLY)
    fcntl.fcntl(f, 51)
    os.close(f)


def cv_pct(vals):
    if len(vals) < 2:
        return 0.0
    m = statistics.mean(vals)
    return round((statistics.stdev(vals) / m) * 100.0, 2) if m > 0 else 0.0


def build_datasets(w, include_small=False):
    r = random.Random(1)
    words = ["".join(r.choices("abcdefghijklmnopqrstuvwxyz", k=r.randrange(3, 9))) for _ in range(4000)]

    def fill(name, files):
        for rel, data in files:
            p = os.path.join(w, name, rel)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            open(p, "wb").write(data)

    fill("text", ((f"t{i}", (" ".join(r.choices(words, k=650000)).encode() * 2)[: 4 << 20]) for i in range(16)))
    fill("big", [("f", r.randbytes(64 << 20))])
    if include_small:
        fill("small", ((f"{i % 100:02}/{i}", r.randbytes(4096)) for i in range(10000)))


def parse_profile(stderr_bytes):
    for line in reversed(stderr_bytes.decode(errors="replace").splitlines()):
        if line.startswith("AWAI_PROFILE "):
            return json.loads(line.split(" ", 1)[1])
    return None


class ApfsTarget:
    def __init__(self, w, kind):
        self.w = w
        self.kind = kind
        self.mnt = os.path.join(w, f"mnt-{kind}")
        self.img = os.path.join(w, f"{kind}.dmg")
        self.secret = b"bench\0" if kind == "apfs-encrypted" else None
        if kind == "apfs":
            self.root = os.path.join(w, "apfs-dir")
            os.makedirs(self.root, exist_ok=True)
        else:
            os.makedirs(self.mnt, exist_ok=True)
            self.root = self.mnt
            enc = ["-encryption", "AES-256", "-stdinpass"] if self.secret else []
            run(
                "hdiutil", "create", "-size", "200m", "-fs", "APFS", "-layout", "NONE",
                "-type", "UDIF", "-volname", "awaitest", *enc, self.img, stdin=self.secret,
            )
            attach_enc = ["-stdinpass"] if self.secret else []
            run("hdiutil", "attach", "-nobrowse", "-noverify", "-mountpoint", self.mnt, *attach_enc, self.img, stdin=self.secret)

    def save(self, src):
        dst = os.path.join(self.root, "d")
        shutil.rmtree(dst, ignore_errors=True)
        run("cp", "-Rp", src, dst)
        flush(self.root)

    def restore(self, to):
        run("cp", "-R", os.path.join(self.root, "d"), to)

    def close(self):
        if self.kind == "apfs":
            shutil.rmtree(self.root, ignore_errors=True)
            return
        for _ in range(5):
            if subprocess.run(["hdiutil", "detach", self.mnt], capture_output=True).returncode == 0:
                break
            time.sleep(1)
        if os.path.exists(self.img):
            os.remove(self.img)
        shutil.rmtree(self.mnt, ignore_errors=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("awaifs_after")
    ap.add_argument("work_dir")
    ap.add_argument("runs", type=int)
    ap.add_argument("out_jsonl")
    ap.add_argument("--before", default=None, help="Baseline uninstrumented awaifs binary")
    ap.add_argument("--before-prof", default=None, help="Baseline profiled awaifs binary (AWAI_PROFILE=1)")
    ap.add_argument("--apfs", action="store_true", help="Also benchmark APFS / APFS image / APFS encrypted image")
    ap.add_argument("--small", action="store_true", help="Also include 10,000 x 4 KiB small files dataset")
    ap.add_argument("--fs-label", default="apfs", help="Label for target filesystem in output records")
    args = ap.parse_args()

    after_bin = os.path.abspath(args.awaifs_after)
    before_bin = os.path.abspath(args.before) if args.before else None
    before_prof = os.path.abspath(args.before_prof) if args.before_prof else None
    w = os.path.realpath(args.work_dir)
    out_path = os.path.abspath(args.out_jsonl)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    if os.path.exists(w):
        sys.exit(f"work_dir already exists: {w}")
    os.makedirs(w)
    if shutil.disk_usage(w).free < 45e9:
        shutil.rmtree(w, ignore_errors=True)
        sys.exit("too little free space (< 45 GB)")

    def emit(row):
        with open(out_path, "a") as fh:
            fh.write(json.dumps(row) + "\n")

    try:
        key = os.path.join(w, "key")
        open(key, "wb").write(random.Random(99).randbytes(32))
        build_datasets(w, include_small=args.small)
        datasets = ["text", "big"] + (["small"] if args.small else [])

        # Prepare one awai-disk-1 image per dataset (saved with after_bin; readable identically by before_bin)
        imgs = {}
        for ds in datasets:
            img = os.path.join(w, f"{ds}.img")
            run(after_bin, "format", img, "128")
            run(after_bin, "save-dir", img, key, os.path.join(w, ds), "1")
            imgs[ds] = img

        # ------------------------------------------------------------------
        # Part 1: Exact AWAI_PROFILE=1 breakdown (1 warmup + args.runs)
        # ------------------------------------------------------------------
        prof_bins = []
        if before_prof:
            prof_bins.append(("before", before_prof))
        prof_bins.append(("after", after_bin))

        for ds in ("text", "big"):
            for mode in ("restore", "verify"):
                for thr in (8, 1):
                    collected = {label: [] for label, _ in prof_bins}
                    for r_idx in range(args.runs + 1):
                        order = prof_bins if r_idx % 2 == 0 else list(reversed(prof_bins))
                        for label, bpath in order:
                            dest = os.path.join(w, "pout")
                            shutil.rmtree(dest, ignore_errors=True)
                            cmd = [bpath, mode, imgs[ds], key] + ([dest] if mode == "restore" else [])
                            env = dict(os.environ, AWAI_THREADS=str(thr), AWAI_PROFILE="1")
                            t0 = time.perf_counter()
                            p = run(*cmd, env=env)
                            wall_ms = (time.perf_counter() - t0) * 1000.0
                            same = True
                            if mode == "restore":
                                if r_idx == 0:
                                    same = subprocess.run(["diff", "-rq", os.path.join(w, ds), dest], capture_output=True).returncode == 0
                                shutil.rmtree(dest, ignore_errors=True)
                            prof = parse_profile(p.stderr)
                            row = {
                                "phase": "profile",
                                "fs": args.fs_label,
                                "variant": label,
                                "data": ds,
                                "mode": mode,
                                "threads": thr,
                                "run": r_idx,
                                "warmup": r_idx == 0,
                                "load": round(os.getloadavg()[0], 2),
                                "wall_ms": round(wall_ms, 3),
                                "same": same,
                                "profile": prof,
                            }
                            if r_idx > 0:
                                collected[label].append(row)
                                emit(row)
                    print(f"\n[PROFILE] fs={args.fs_label} data={ds} mode={mode} thr={thr}")
                    for label, _ in prof_bins:
                        rows = collected[label]
                        walls = [x["wall_ms"] for x in rows]
                        wcnt = rows[0]["profile"]["workers"] or 1
                        med = lambda k: statistics.median(x["profile"].get(k, 0) for x in rows) / 1e6
                        print(
                            f"  {label:7}: wall={statistics.median(walls):6.2f}ms (range {min(walls):.1f}-{max(walls):.1f}, cv={cv_pct(walls):4.1f}%) | "
                            f"init={med('init_ns'):.2f} idx={med('index_ns'):.2f} meta={med('meta_ns'):.2f} spn={med('spawn_ns'):.2f} "
                            f"wt={med('wait_ns'):.2f} pout={med('output_ns'):.2f} tear={med('teardown_ns'):.2f} | "
                            f"w/{wcnt}: pread={med('w_pread_ns')/wcnt:.2f} sha={med('w_sha_ns')/wcnt:.2f} gcm={med('w_gcm_ns')/wcnt:.2f} "
                            f"zload={med('w_zload_ns')/wcnt:.2f} huf={med('w_huf_ns')/wcnt:.2f} seqtab={med('w_seqtab_ns')/wcnt:.2f} "
                            f"seq={med('w_seqloop_ns')/wcnt:.2f} rawcp={med('w_rawcopy_ns')/wcnt:.2f} wout={med('w_out_ns')/wcnt:.2f}"
                        )

        # ------------------------------------------------------------------
        # Part 2: Uninstrumented end-to-end restore comparison (before vs after vs APFS)
        # ------------------------------------------------------------------
        apfs_targets = {}
        try:
            tools = []
            if before_bin:
                tools.append(("awaifs-before", before_bin))
            tools.append(("awaifs-after", after_bin))
            if args.apfs:
                for kind in ("apfs", "apfs-image", "apfs-encrypted"):
                    apfs_targets[kind] = ApfsTarget(w, kind)
                    tools.append((kind, None))

            for ds in datasets:
                for kind, tgt in apfs_targets.items():
                    tgt.save(os.path.join(w, ds))
                collected = {name: [] for name, _ in tools}
                for r_idx in range(args.runs + 1):
                    order = tools if r_idx % 2 == 0 else list(reversed(tools))
                    for name, bpath in order:
                        dest = os.path.join(w, "cout")
                        shutil.rmtree(dest, ignore_errors=True)
                        t0 = time.perf_counter()
                        if bpath is not None:
                            run(bpath, "restore", imgs[ds], key, dest)
                        else:
                            apfs_targets[name].restore(dest)
                        ms = (time.perf_counter() - t0) * 1000.0
                        same = subprocess.run(["diff", "-rq", os.path.join(w, ds), dest], capture_output=True).returncode == 0
                        shutil.rmtree(dest, ignore_errors=True)
                        row = {
                            "phase": "compare",
                            "fs": args.fs_label,
                            "tool": name,
                            "data": ds,
                            "run": r_idx,
                            "warmup": r_idx == 0,
                            "load": round(os.getloadavg()[0], 2),
                            "restore_ms": round(ms, 3),
                            "same": same,
                            "stored_bytes": os.stat(imgs[ds]).st_blocks * 512 if bpath is not None else (67108864 if ds != "small" else 40960000),
                        }
                        if r_idx > 0:
                            collected[name].append(row)
                            emit(row)
                print(f"\n[COMPARE] fs={args.fs_label} data={ds} (uninstrumented, 1 warmup + {args.runs} runs)")
                for name, _ in tools:
                    vals = [x["restore_ms"] for x in collected[name]]
                    ok = all(x["same"] for x in collected[name])
                    print(
                        f"  {name:16}: median={statistics.median(vals):6.1f}ms (range {min(vals):.1f}-{max(vals):.1f}, cv={cv_pct(vals):4.1f}%) "
                        f"{'same' if ok else 'DIFFERENT'}"
                    )
        finally:
            for tgt in apfs_targets.values():
                tgt.close()
    finally:
        shutil.rmtree(w, ignore_errors=True)


if __name__ == "__main__":
    main()
