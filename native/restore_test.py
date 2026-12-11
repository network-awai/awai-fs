#!/usr/bin/env python3
"""AWAI-4415: targeted reliability, edge-case, corruption, concurrency, and SIGKILL tests for
unzstd / zblock-open / huf-stream4 / index-range / parallel restore.

  native/restore_test.py AWAIFS NEW-DIR [SEED]
"""
import hashlib, os, random, re, shutil, signal, struct, subprocess, sys, threading, time

B = os.path.abspath(sys.argv[1])
W = os.path.realpath(sys.argv[2])
seed = int((sys.argv + ["1"])[3])
os.mkdir(W)
r = random.Random(seed)
bad = 0
done = {}


def check(what, ok, *more):
    global bad
    done[what] = done.get(what, 0) + 1
    if not ok:
        bad += 1
        print("BAD", what, *more, flush=True)


def run(*a, **e):
    return subprocess.run([B, *a], capture_output=True, env=dict(os.environ, **e))


def tree_meta(d):
    out = {}
    for base, _, fs in os.walk(d):
        for f in fs:
            p = os.path.join(base, f)
            st = os.lstat(p)
            rel = os.path.relpath(p, d)
            out[rel] = (
                hashlib.sha256(open(p, "rb").read()).digest(),
                st.st_mode & 0o777,
                int(st.st_mtime_ns // 1_000_000),
            )
    return out


def tree_bytes(d):
    return {
        os.path.relpath(os.path.join(b, f), d): hashlib.sha256(
            open(os.path.join(b, f), "rb").read()
        ).digest()
        for b, _, fs in os.walk(d)
        for f in fs
    }


def zstd_cmd(mode, data):
    f = os.path.join(W, "zcase")
    open(f, "wb").write(data)
    return run("zstd-test", f, mode)


def frame(blocks, fhd=0x20, fcs=b""):
    # ZSTD magic + Frame_Header_Descriptor (Single_Segment=1 by default) + optional FCS + blocks
    return struct.pack("<IB", 0xFD2FB528, fhd) + fcs + b"".join(blocks)


def raw_block(payload, last=True):
    hdr = (1 if last else 0) | (0 << 1) | (len(payload) << 3)
    return hdr.to_bytes(3, "little") + payload


def rle_block(byte_val, rep, last=True):
    hdr = (1 if last else 0) | (1 << 1) | (rep << 3)
    return hdr.to_bytes(3, "little") + bytes([byte_val])


def comp_block(payload, last=True):
    hdr = (1 if last else 0) | (2 << 1) | (len(payload) << 3)
    return hdr.to_bytes(3, "little") + payload


def make_rle_seq_block(lits, ll_code, of_code, ml_code, seq_bits, count=1, last=True):
    # Raw literals (type=0) + RLE FSE tables (mode=1 for LL/OF/ML: modes byte = 0b01_01_01_00 = 0x54)
    n = len(lits)
    if n < 32:
        lh = bytes([(n << 3)])
    elif n < 4096:
        lh = struct.pack("<H", 0x4 | (n << 4))
    else:
        lh = (0xC | (n << 4)).to_bytes(3, "little")
    if count < 128:
        ch = bytes([count])
    else:
        ch = bytes([0x80 | (count >> 8), count & 0xFF])
    body = lh + lits + ch + bytes([0x54, ll_code, of_code, ml_code]) + seq_bits
    return comp_block(body, last=last)


# ---------------------------------------------------------------------------
# 1. Zstd / zblock-open / huf-stream4 valid boundary round-trips
# ---------------------------------------------------------------------------
words = [bytes(r.choices(b"abcdefghijklmnopqrstuvwxyz", k=r.randrange(3, 9))) for _ in range(500)]
edge_payloads = [
    ("1B", b"a"),
    ("6B", b"abcdef"),
    ("7B", b"abcdefg"),
    ("8B", b"abcdefgh"),
    ("15B", b"0123456789abcde"),
    ("16B", b"0123456789abcdef"),
    ("17B", b"0123456789abcdefg"),
    ("48B", b"abcd" * 12),
    ("49B", b"abcd" * 12 + b"z"),
    ("1024B-text", (b" ".join(r.choices(words, k=300)))[:1024]),
    ("1030B-4stream-edge", (b" ".join(r.choices(words, k=300)))[:1030]),
    ("131071B", (b" ".join(r.choices(words, k=30000)))[:131071]),
    ("131072B-1blk", (b" ".join(r.choices(words, k=30000)))[:131072]),
    ("131073B-2blk", (b" ".join(r.choices(words, k=30000)))[:131073]),
    ("262104B-full-chunk", (b" ".join(r.choices(words, k=60000)))[:262104]),
    ("rle-off1", b"X" * 50000),
    ("rle-off2", b"XY" * 25000),
    ("rle-off3", b"XYZ" * 16000),
    ("rle-off5", b"ABCDE" * 10000),
    ("rle-off7", b"ABCDEFG" * 7000),
    ("rle-off8", b"ABCDEFGH" * 6000),
]
# Repeat-offset + alternating short/long literals & matches
b_mix = bytearray(b"HEADER_SEED_0123456789abcdef")
while len(b_mix) < 150000:
    if r.random() < 0.45:
        b_mix += bytes(r.choices(b"abcdefghijklmno ", k=r.choice([0, 1, 2, 7, 8, 9, 15, 16, 17, 48, 49, 200])))
    else:
        off = r.choice([1, 2, 3, 4, 7, 8, 9, 16, 17, 64, min(len(b_mix), 4096)])
        ml = r.choice([3, 4, 7, 8, 9, 15, 16, 17, 48, 49, 250])
        s = len(b_mix) - off
        for i in range(ml):
            b_mix.append(b_mix[s + i])
edge_payloads.append(("mixed-overlap-repeat", bytes(b_mix[:262104])))

for name, data in edge_payloads:
    pc = zstd_cmd("c", data)
    pd = zstd_cmd("d", pc.stdout) if pc.returncode == 0 else None
    check("zstd edge roundtrip", pc.returncode == 0 and pd is not None and pd.returncode == 0 and pd.stdout == data, name)

# Valid crafted RLE FSE sequence block with off=1 (ll=4, ml=8, ov=1 -> repeat r0=1, with ll>0)
# Wait: for count=1, RLE tables have al=0 -> 0 initial state bits, ll_code=4 (base=4, 0 extra),
# of_code=0 (base=1, 0 extra -> ov=1 -> which=0 -> r0=1), ml_code=5 (base=8, 0 extra).
# Bitstream has only the marker bit (0x01).
valid_rle_seq = frame([make_rle_seq_block(b"ABCD", 4, 0, 5, bytes([0x01]), count=1)], fcs=bytes([12]))
p = zstd_cmd("d", valid_rle_seq)
check("zstd crafted RLE-FSE valid", p.returncode == 0 and p.stdout == b"ABCD" + b"D" * 8, p.returncode, p.stderr[:120])

# ---------------------------------------------------------------------------
# 2. Adversarial / malformed Zstd frames (must fail cleanly with exit 1, never crash)
# ---------------------------------------------------------------------------
bad_frames = [
    ("bad-magic", b"\x00\x00\x00\x00\x20\x00\x01\x00\x00"),
    ("truncated-hdr", b"\x28\xb5\x2f\xfd\x20"),
    ("reserved-bit", frame([raw_block(b"hi")], fhd=0x28, fcs=bytes([2]))),
    ("block-type-3", struct.pack("<IBB", 0xFD2FB528, 0x20, 1) + ((1 | (3 << 1) | (1 << 3)).to_bytes(3, "little") + b"x")),
    ("block-over-128k", struct.pack("<IBB", 0xFD2FB528, 0x20, 1) + ((1 | (0 << 1) | (131073 << 3)).to_bytes(3, "little"))),
    ("output-overrun-cap", frame([rle_block(65, 131072, last=False), rle_block(66, 131072, last=False), rle_block(67, 100, last=True)], fcs=bytes([0]))),
    ("empty-comp-block", frame([comp_block(b"")], fcs=bytes([0]))),
    ("truncated-raw-block", frame([((1 | (0 << 1) | (50 << 3)).to_bytes(3, "little") + b"short")], fcs=bytes([50]))),
    # Repeat FSE table (mode=3) with no prior table: modes=0xFC
    ("repeat-fse-no-prior", frame([comp_block(bytes([0x08, 0x41, 0x01, 0xFC, 0x01]))], fcs=bytes([1]))),
    # RLE FSE symbol out of range (ll_code=40 > 35)
    ("rle-ll-oob", frame([make_rle_seq_block(b"ABCD", 40, 0, 0, bytes([0x01]))], fcs=bytes([7]))),
    # Sequence oc > 18 (of_code=19)
    ("seq-oc-gt-18", frame([make_rle_seq_block(b"ABCD", 4, 19, 0, bytes([0xFF, 0xFF, 0x07]))], fcs=bytes([7]))),
    # Sequence off == 0 via ll=0, ov=3 -> which=3 -> r0-1 = 1-1 = 0!
    # of_code=1 (base=2, 1 extra bit = 1 -> ov=3), ll_code=0 (ll=0), ml_code=0 (ml=3)
    # Bitstream: 1 extra bit (1) + marker bit (1) -> 0b11 = 0x03
    ("seq-off-zero", frame([make_rle_seq_block(b"", 0, 1, 0, bytes([0x03]))], fcs=bytes([3]))),
    # Sequence off > at2 (r1=4, at2=2 via ll=2, of_code=1 with bit=0 -> ov=2 -> which=1 -> r1=4 > 2)
    ("seq-off-gt-at2", frame([make_rle_seq_block(b"AB", 2, 1, 0, bytes([0x02]))], fcs=bytes([5]))),
    # Sequence literal overrun (used + ll > litn: litn=2, ll=5)
    ("seq-lit-overrun", frame([make_rle_seq_block(b"AB", 5, 0, 0, bytes([0x01]))], fcs=bytes([8]))),
    # Sequence bitstream underflow (needs 10 extra bits for of_code=10, only 1 bit present)
    ("seq-bit-underflow", frame([make_rle_seq_block(b"ABCD", 4, 10, 0, bytes([0x02]))], fcs=bytes([7]))),
    # Sequence non-zero trailing pos (extra unused bits left over at end of sequences)
    ("seq-trailing-bits", frame([make_rle_seq_block(b"ABCD", 4, 0, 0, bytes([0x04]))], fcs=bytes([7]))),
    # Sequence empty bitstream (0x00 marker byte)
    ("seq-zero-marker", frame([make_rle_seq_block(b"ABCD", 4, 0, 0, bytes([0x00]))], fcs=bytes([7]))),
    # Huffman 4-stream with size < 6 (type=2, sf=1, size=4, packed=10)
    ("huf-4stream-small-size", frame([comp_block(struct.pack("<I", 2 | (1 << 2) | (4 << 4) | (10 << 14))[:3] + bytes([0x81, 0x10, 0x01, 0x00, 0x01, 0x00, 0x01, 0x00, 0x01, 0x01]))], fcs=bytes([4]))),
    # Huffman 4-stream jump table sum > packed
    ("huf-4stream-bad-jump", frame([comp_block(struct.pack("<I", 2 | (1 << 2) | (20 << 4) | (10 << 14))[:3] + bytes([0x81, 0x10, 0x50, 0x00, 0x50, 0x00, 0x50, 0x00, 0x01, 0x01]))], fcs=bytes([20]))),
    # Huffman repeat tree (type=3) without prior tree
    ("huf-repeat-no-prior", frame([comp_block(struct.pack("<I", 3 | (0 << 2) | (10 << 4) | (4 << 14))[:3] + bytes([0xFF, 0xFF, 0xFF, 0x01]))], fcs=bytes([10]))),
]

for name, blob in bad_frames:
    p = zstd_cmd("d", blob)
    check("zstd malformed refused", p.returncode == 1, name, p.returncode, p.stderr[:120])

# Random mutations of valid compressed text chunk (must exit 0 or 1, never crash/signal)
sample_comp = zstd_cmd("c", (b" ".join(r.choices(words, k=8000)))[:32768]).stdout
for i in range(100):
    q = bytearray(sample_comp)
    for _ in range(r.randrange(1, 5)):
        q[r.randrange(4, len(q))] ^= 1 << r.randrange(8)
    p = zstd_cmd("d", bytes(q))
    check("zstd random mutation no crash", p.returncode in (0, 1), i, p.returncode)

# ---------------------------------------------------------------------------
# 3. Multi-file parallel restore, single big-file, mixed tree, and damage isolation
# ---------------------------------------------------------------------------
KEY = os.path.join(W, "key")
open(KEY, "wb").write(r.randbytes(32))

# 3a. Multi-file compressible tree (triggers restore-parallel?: 16 files x 1.5 MiB = 24 MiB, > 64 units)
SRC_MULTI = os.path.join(W, "src-multi")
os.mkdir(SRC_MULTI)
for i in range(16):
    sub = os.path.join(SRC_MULTI, f"d{i % 4}")
    os.makedirs(sub, exist_ok=True)
    fp = os.path.join(sub, f"t{i}")
    data = (b" ".join(r.choices(words, k=200000)) * 2)[: 1500 * 1024]
    open(fp, "wb").write(data)
    os.chmod(fp, 0o640 if i % 2 == 0 else 0o755)
    t_ns = (1700000000 + i * 100) * 1_000_000_000
    os.utime(fp, ns=(t_ns, t_ns))
# Also add 2 tiny inline files (<= 512 bytes) to verify inline + parallel chunked files together
open(os.path.join(SRC_MULTI, "tiny.txt"), "wb").write(b"hello inline")
os.chmod(os.path.join(SRC_MULTI, "tiny.txt"), 0o600)
open(os.path.join(SRC_MULTI, "empty.txt"), "wb").write(b"")

IMG_MULTI = os.path.join(W, "multi.img")
check("format multi", run("format", IMG_MULTI, "64").returncode == 0)
check("save multi", run("save-dir", IMG_MULTI, KEY, SRC_MULTI, "1").returncode == 0)
OUT_MULTI = os.path.join(W, "out-multi")
p = run("restore", IMG_MULTI, KEY, OUT_MULTI)
check("restore multi exact meta+bytes", p.returncode == 0 and tree_meta(OUT_MULTI) == tree_meta(SRC_MULTI), p.stderr[:120])
shutil.rmtree(OUT_MULTI)

# 3b. Folder drive restore (verify restore-parallel? works on folder drives too)
FOLDER_DRV = os.path.join(W, "folder-drv")
check("save folder-drv", run("save-dir", FOLDER_DRV, KEY, SRC_MULTI, "1").returncode == 0)
p = run("restore", FOLDER_DRV, KEY, OUT_MULTI)
check("restore folder-drv exact", p.returncode == 0 and tree_meta(OUT_MULTI) == tree_meta(SRC_MULTI), p.stderr[:120])
shutil.rmtree(OUT_MULTI)

# 3c. Damaged chunk in middle of 16-file parallel restore:
#     Must leave ZERO partial file for the damaged file, restore all other files intact, name damaged file on stderr, exit 1!
raw_multi = bytearray(open(IMG_MULTI, "rb").read())
# Find pack record (unit 8 = offset 32768), pack data starts at 36864; flip 1 byte in the middle of the pack
dmg_img = os.path.join(W, "multi-dmg.img")
dmg_bytes = bytearray(raw_multi)
pack_len = struct.unpack_from("<q", raw_multi, 32768 + 16)[0]
# Corrupt a byte well inside a chunk payload (mid-pack)
dmg_bytes[36864 + pack_len // 2] ^= 0xFF
open(dmg_img, "wb").write(dmg_bytes)
p = run("restore", dmg_img, KEY, OUT_MULTI)
restored_map = tree_bytes(OUT_MULTI)
expected_map = tree_bytes(SRC_MULTI)
missing = sorted(set(expected_map) - set(restored_map))
wrong = [k for k, v in restored_map.items() if expected_map.get(k) != v]
check(
    "parallel restore damage isolation (no partial/wrong file)",
    p.returncode == 1
    and len(missing) >= 1
    and len(restored_map) >= 14
    and len(wrong) == 0
    and all(m.encode() in p.stderr for m in missing),
    p.returncode,
    missing,
    len(wrong),
    p.stderr[:200],
)
shutil.rmtree(OUT_MULTI)

# 3d. Corrupted CARv1 varint / header in pack -> must trigger index-range-full fallback cleanly!
dmg_hdr = bytearray(raw_multi)
dmg_hdr[36864 + 18] = 0xFF  # bad varint right after CARv1 header
dmg_hdr[36864 + 19] = 0xFF
dmg_hdr[36864 + 20] = 0xFF
dmg_hdr_img = os.path.join(W, "multi-badvarint.img")
open(dmg_hdr_img, "wb").write(dmg_hdr)
p = run("restore", dmg_hdr_img, KEY, OUT_MULTI)
restored_hdr = tree_bytes(OUT_MULTI)
wrong_hdr = [k for k, v in restored_hdr.items() if expected_map.get(k) != v]
check(
    "index-range fast->full fallback on bad varint",
    p.returncode == 1 and len(wrong_hdr) == 0 and len(restored_hdr) >= 10 and b"pack-varint" in p.stderr,
    p.returncode,
    len(restored_hdr),
    len(wrong_hdr),
    p.stderr[:200],
)
shutil.rmtree(OUT_MULTI)

# 3e. Truncated pack record on disk (shortened record length in AWAIREC1) -> fails cleanly
dmg_trunc = bytearray(raw_multi)
struct.pack_into("<q", dmg_trunc, 32768 + 16, pack_len - 500)
# Recompute unit-sum? No — even without recomputing, record checksum catches it!
dmg_trunc_img = os.path.join(W, "multi-trunc.img")
open(dmg_trunc_img, "wb").write(dmg_trunc)
p = run("restore", dmg_trunc_img, KEY, OUT_MULTI)
check("truncated record refused", p.returncode == 1 and p.stderr != b"", p.returncode, p.stderr[:120])
shutil.rmtree(OUT_MULTI, ignore_errors=True)

# 3f. Single big incompressible file (~20 MiB -> > 64 chunks, triggers chunk-parallel run-units + direct? decrypt)
SRC_BIG = os.path.join(W, "src-big")
os.mkdir(SRC_BIG)
open(os.path.join(SRC_BIG, "big.bin"), "wb").write(r.randbytes(20 << 20))
IMG_BIG = os.path.join(W, "big.img")
check("format big", run("format", IMG_BIG, "64").returncode == 0)
check("save big", run("save-dir", IMG_BIG, KEY, SRC_BIG, "1").returncode == 0)
OUT_BIG = os.path.join(W, "out-big")
p = run("restore", IMG_BIG, KEY, OUT_BIG)
check("restore single big exact", p.returncode == 0 and tree_bytes(OUT_BIG) == tree_bytes(SRC_BIG), p.stderr[:120])
shutil.rmtree(OUT_BIG)

# ---------------------------------------------------------------------------
# 4. Concurrent restore + competing save (zero torn snapshots, zero errors)
# ---------------------------------------------------------------------------
CONC_SRC = os.path.join(W, "conc-src")
os.mkdir(CONC_SRC)
CONC_IMG = os.path.join(W, "conc.img")
check("format conc", run("format", CONC_IMG, "96").returncode == 0)
snapshots = []
for i in range(12):
    open(os.path.join(CONC_SRC, f"c{i}"), "wb").write((f"v0-file{i}-".encode() * 60000)[:512 * 1024])
check("conc initial save", run("save-dir", CONC_IMG, KEY, CONC_SRC, "1").returncode == 0)
snapshots.append(tree_bytes(CONC_SRC))

stop_flag = threading.Event()
reader_errors = []
reader_ok = [0]


def reader_loop(tid):
    n = 0
    while not stop_flag.is_set():
        out = os.path.join(W, f"conc-out-{tid}-{n}")
        p = run("restore", CONC_IMG, KEY, out)
        if p.returncode != 0:
            reader_errors.append((tid, n, p.returncode, p.stderr[:120]))
        else:
            got = tree_bytes(out)
            if not any(got == snap for snap in snapshots):
                reader_errors.append((tid, n, "TORN_SNAPSHOT", len(got)))
            else:
                reader_ok[0] += 1
        shutil.rmtree(out, ignore_errors=True)
        n += 1


threads = [threading.Thread(target=reader_loop, args=(t,)) for t in range(3)]
for th in threads:
    th.start()

for ver in range(2, 6):
    time.sleep(0.05)
    # Build new snapshot in a fresh dir so snapshots list is updated BEFORE save commits
    for i in range(12):
        open(os.path.join(CONC_SRC, f"c{i}"), "wb").write((f"v{ver}-file{i}-".encode() * 60000)[:512 * 1024])
    snapshots.append(tree_bytes(CONC_SRC))
    ps = run("save-dir", CONC_IMG, KEY, CONC_SRC, str(ver))
    check("conc writer save", ps.returncode == 0, ver, ps.stderr[:120])

time.sleep(0.1)
stop_flag.set()
for th in threads:
    th.join()
check("concurrent restore + competing save", len(reader_errors) == 0 and reader_ok[0] >= 6, reader_ok[0], reader_errors[:3])

# ---------------------------------------------------------------------------
# 5. SIGKILL mid-restore (drive undamaged + clean recovery on fresh target)
# ---------------------------------------------------------------------------
img_multi_hash = hashlib.sha256(open(IMG_MULTI, "rb").read()).digest()
img_big_hash = hashlib.sha256(open(IMG_BIG, "rb").read()).digest()

for label, img, expected_src, expected_hash in [
    ("multi-parallel", IMG_MULTI, SRC_MULTI, img_multi_hash),
    ("big-chunk", IMG_BIG, SRC_BIG, img_big_hash),
]:
    for trial in range(5):
        out = os.path.join(W, f"kill-{label}-{trial}")
        proc = subprocess.Popen([B, "restore", img, KEY, out], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        time.sleep(0.005 + trial * 0.006)
        if proc.poll() is None:
            proc.send_signal(signal.SIGKILL)
        proc.wait()
        # Give any short-lived child worker a brief moment to finish/exit if parent was SIGKILLed
        time.sleep(0.15)
        shutil.rmtree(out, ignore_errors=True)
    # Verify source drive is completely untouched and fresh restore succeeds 100%
    after_hash = hashlib.sha256(open(img, "rb").read()).digest()
    pv = run("verify", img, KEY)
    out_ok = os.path.join(W, f"recover-{label}")
    pr = run("restore", img, KEY, out_ok)
    check(
        f"SIGKILL mid-restore safe recovery ({label})",
        after_hash == expected_hash and pv.returncode == 0 and pr.returncode == 0 and tree_bytes(out_ok) == tree_bytes(expected_src),
        pv.returncode,
        pr.returncode,
    )
    shutil.rmtree(out_ok, ignore_errors=True)

# ---------------------------------------------------------------------------
# 6. Memory / RSS bound check on 24 MiB restore (no runaway leak)
# ---------------------------------------------------------------------------
out_rss = os.path.join(W, "out-rss")
pt = subprocess.run(["/usr/bin/time", "-l", B, "restore", IMG_MULTI, KEY, out_rss], capture_output=True)
shutil.rmtree(out_rss, ignore_errors=True)
m = re.search(rb"(\d+)\s+maximum resident set size", pt.stderr)
max_rss = int(m.group(1)) if m else -1
check("restore peak RSS bounded (< 100 MiB)", pt.returncode == 0 and 0 < max_rss < 100 * 1024 * 1024, max_rss)

print({**done}, "max_rss_mib", round(max_rss / (1024 * 1024), 2), "bad", bad)
sys.exit(bad > 0)
