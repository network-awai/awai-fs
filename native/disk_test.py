#!/usr/bin/env python3
"""AWAI-4414: the disk format, with made-up data in a new directory.

  native/disk_test.py AWAIFS LOG.dylib NEW-DIR [SEED]      (clang -dynamiclib native/disk_log.c -o LOG.dylib)

Power cuts: what was written before the last sync is there; of what was written after, any of the 512-byte parts.
Damage: whatever is changed, what is read is right, or the program says that it is not."""
import hashlib, os, random, shutil, signal, struct, subprocess, sys, time

B, LOG, W, seed = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), os.path.realpath(sys.argv[3]), int((sys.argv + ['1'])[4])
os.mkdir(W)
KEY, IMG, SRC, OUT = (W + '/' + n for n in ('key', 'img', 'src', 'out'))
r, bad, done = random.Random(seed), 0, {}
open(KEY, 'wb').write(r.randbytes(32)); os.mkdir(SRC)


def run(*a, **e): return subprocess.run([B, *a], capture_output=True, env=dict(os.environ, **e))
def check(what, ok, *more):
    global bad
    done[what] = done.get(what, 0) + 1
    if not ok: bad += 1; print('BAD', what, *more)
def tree(d): return {os.path.relpath(os.path.join(b, f), d): hashlib.sha256(open(os.path.join(b, f), 'rb').read()).digest() for b, _, fs in os.walk(d) for f in fs}
def restored(img, **e):
    shutil.rmtree(OUT, ignore_errors=True)
    p = run('restore', img, KEY, OUT, **e)
    return p, tree(OUT) if os.path.isdir(OUT) else {}
def put(name, data): open(SRC + '/' + name, 'wb').write(data)
def save(img, n, **e): return run('save-dir', img, KEY, SRC, str(n), '--remove', **e)
def format_(img, mb=64): return run('format', img, str(mb))


# Ordinary use, and what must be refused.
check('format', format_(IMG).returncode == 0 and os.path.getsize(IMG) == 64 << 20)
before = open(IMG, 'rb').read()
check('format never overwrites', format_(IMG).returncode == 1 and open(IMG, 'rb').read() == before)
for size in ('0', 'x', '99999999'): check('bad size', format_(W + '/no', size).returncode == 1 and not os.path.exists(W + '/no'))
check('nothing saved', run('list', IMG, KEY).returncode == 1)
trees, log, at_end = [{}], W + '/log', [0]
for n in range(1, 9):
    for _ in range(4):
        k = r.randrange(12); name = f'f{k}'
        if r.random() < .2 and os.path.exists(SRC + '/' + name) and len(os.listdir(SRC)) > 2: os.remove(SRC + '/' + name)
        else: put(name, r.randbytes(r.choice([0, 5, 600, 5000, 300000, 1500000])) if r.random() < .6 else b'some words ' * r.randrange(1, 60000))
    p = save(IMG, n, DYLD_INSERT_LIBRARIES=LOG, IMG=IMG, LOG_TO=log)
    check('save', p.returncode == 0 and p.stdout.startswith(b'%d ' % n), p.stderr)
    trees.append(tree(SRC)); at_end.append(os.path.getsize(log))
p, t = restored(IMG); check('restore', p.returncode == 0 and t == trees[-1], p.stderr)
for n in range(1, 9):
    p, t = restored(IMG, AWAI_SEQUENCE=str(n)); check('restore an older commit', p.returncode == 0 and t == trees[n], n, p.stderr)
check('no such commit', run('list', IMG, KEY, AWAI_SEQUENCE='9').returncode == 1)
open(W + '/ops', 'w').write(''); other = W + '/key2'; open(other, 'wb').write(r.randbytes(32))
check('wrong key', run('list', IMG, other).returncode == 1)
check('unchanged', save(IMG, 9).stdout == b'unchanged\n')
whole = open(IMG, 'rb').read()

# A second writer.
hold = subprocess.Popen([sys.executable, '-c', 'import fcntl,sys;f=open(sys.argv[1],"r+b");fcntl.flock(f,fcntl.LOCK_EX);print(1,flush=True);sys.stdin.read()', IMG], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
hold.stdout.readline(); put('second', b'x'); p = save(IMG, 9)
check('a second writer is refused', p.returncode == 1 and b'in use' in p.stderr and open(IMG, 'rb').read() == whole, p.stderr)
hold.stdin.close(); hold.wait(); os.remove(SRC + '/second')

# Power cuts.
raw, ops, at = open(log, 'rb').read(), [], 0
while at < len(raw):
    op, where, n = struct.unpack_from('<qqq', raw, at); ops.append((op, where, raw[at + 24:at + 24 + n], at)); at += 24 + n
STATE = W + '/state'
def cut(i, lost):
    """The disk when the power went before operation i."""
    image = bytearray(before); sync = max([k for k in range(i) if ops[k][0] == 2], default=-1)
    for k in range(i):
        op, where, data, _ = ops[k]
        if op != 1: continue
        for o in range(0, len(data), 512):
            if k < sync or r.random() >= lost: image[where + o:where + min(o + 512, len(data))] = data[o:o + 512]
    open(STATE, 'wb').write(image)
for i in range(len(ops) + 1):
    for lost in (0, .1, .5, .9, 1):
        cut(i, lost)
        here = ops[i][3] if i < len(ops) else len(raw)
        low = max(n for n in range(9) if at_end[n] <= here); high = min(low + 1, 8)
        p, t = restored(STATE)
        n = next((n for n in (high, low) if trees[n] == t), None) if p.returncode == 0 else None
        check('power cut', n is not None if low else p.returncode == 0 and n is not None or b'nothing is saved' in p.stderr, i, lost, low, p.stderr)
        if r.random() < .3: # and saving goes on from there
            p = save(STATE, 99); q, t = restored(STATE); check('save after a power cut', p.returncode == 0 and q.returncode == 0 and t == tree(SRC), i, lost, p.stderr, q.stderr)

# What an unfinished save left behind, just where the log ends after the next one.
left = W + '/left'
for f in os.listdir(SRC): os.remove(SRC + '/' + f)
put('a', b'small'); format_(left, 1); save(left, 1); clean = open(left, 'rb').read();
for size in range(600, 16000, 400):
    put('b', r.randbytes(size)); open(left, 'wb').write(clean); save(left, 2); got = open(left, 'rb').read()
    head = max(o for o in range(32768, len(got), 4096) if got[o:o + 8] == b'AWAIREC1')
    image = bytearray(clean); image[head:head + 4096] = got[head:head + 4096]; open(left, 'wb').write(image)
    os.remove(SRC + '/b'); put('a', b'other'); save(left, 2); p, t = restored(left)
    check('an unfinished save is not taken for a finished one', p.returncode == 0 and t == tree(SRC), size, p.stderr); put('a', b'small')

# Two histories of one disk that take up the same room: what is left of one is not taken for the other's.
for f in os.listdir(SRC): os.remove(SRC + '/' + f)
one, two = W + '/one', W + '/two'
put('a', b'first'); format_(one, 1); save(one, 1); shutil.copy(one, two)
put('a', r.randbytes(5000)); save(one, 2); put('a', r.randbytes(5000)); save(one, 3)
put('a', r.randbytes(5000)); save(two, 2); mine = tree(SRC)
a, b = open(one, 'rb').read(), open(two, 'rb').read()
end = max(o for o in range(32768, len(b) - 4096, 4096) if b[o:o + 8] == b'AWAIREC1') + 4096
check('the histories meet', a[end:end + 8] == b'AWAIREC1' and struct.unpack_from('<q', a, end + 24)[0] == end)
open(two, 'wb').write(b[:end] + a[end:-4096] + b[-4096:]); p, t = restored(two)
check('another history is not taken for this one', p.returncode == 0 and t == mine, p.stderr)

# Damage.
used = max((where + len(d) for op, where, d, _ in ops if op == 1)); ends = [0, 4096, 8192, len(whole) - 4096]
heads = [at for at in range(32768, used, 4096) if whole[at:at + 8] == b'AWAIREC1']
def damaged(image, what):
    open(STATE, 'wb').write(image)
    p, t = restored(STATE); all_ = all(t.get(k) == v for k, v in trees[-1].items()) and len(t) == len(trees[-1])
    latest = whole[heads[-1]:heads[-1] + 4096] == image[heads[-1]:heads[-1] + 4096]
    # The newest record alone, if damaged, looks like a save that was not finished: the mark behind it says otherwise.
    check(what, p.returncode >= 0 and (all_ if p.returncode == 0 else p.stderr != b''), p.returncode, p.stderr[-200:])
    check('no wrong bytes: ' + what, p.returncode != 0 or all(any(t2.get(k) == v for t2 in trees) for k, v in t.items()))
    return p
for _ in range(400):
    image = bytearray(whole); o = r.choice([r.randrange(32768, used), r.choice(heads) + r.randrange(256), r.choice(ends) + r.randrange(256)])
    image[o] ^= 1 << r.randrange(8); damaged(image, 'one bit')
for _ in range(100):
    image = bytearray(whole); o = r.choice([r.randrange(8, used // 4096) * 4096, r.choice(heads)]); image[o:o + 4096] = r.choice([bytes(4096), r.randbytes(4096)]); damaged(image, 'one unit')
for h in heads:
    image = bytearray(whole); image[h:h + 4096] = bytes(4096); check('a lost record is noticed', damaged(image, 'a record').returncode != 0, h)
for h in heads:
    for o in (8, 200, 230): image = bytearray(whole); image[h + o] ^= 1; check('a changed record is noticed', run('verify', STATE, KEY).returncode != 0 if open(STATE, 'wb').write(image) else False, h, o)
image = bytearray(whole); image[0:4096] = bytes(4096); check('the second label serves', damaged(image, 'a label').returncode == 0)
image[-4096:] = bytes(4096); check('no label', damaged(image, 'both labels').returncode == 1)
for size in (0, 1, 4096, 1 << 20, used, len(whole) - 1): open(STATE, 'wb').write(whole[:size]); p, t = restored(STATE); check('cut short', p.returncode == 1, size)
for _ in range(30): open(STATE, 'wb').write(r.randbytes(1 << 20)); check('noise', run('list', STATE, KEY).returncode == 1)

# A full disk.
small = W + '/small'; format_(small, 4)
for f in os.listdir(SRC): os.remove(SRC + '/' + f)
put('keep', r.randbytes(1000000)); check('save on a small disk', save(small, 1).returncode == 0); kept = tree(SRC)
for n in range(6):
    put('more', r.randbytes(5000000 if n % 2 else 2500000)); p = save(small, 2 + n)
    if p.returncode: check('a full disk says so', b'full' in p.stderr and p.stdout == b'', p.stderr)
    else: kept = tree(SRC)
    q, t = restored(small); check('a full disk keeps what it had', q.returncode == 0 and t == kept and os.path.getsize(small) == 4 << 20, n, q.stderr)

# ---- AWAI-4421: space reuse, compaction, compatibility, races, damage, power cuts, SIGKILL ----
def disk_end_mark(path):
    raw = open(path, 'rb').read()
    did = raw[32:48]
    marks = [struct.unpack_from('<q', raw, i * 4096 + 8)[0] for i in (1, 2) if raw[i * 4096:i * 4096 + 8] == b'AWAIMRK1' and raw[i * 4096 + 32:i * 4096 + 48] == did]
    return max(marks, default=0)

OLD = os.environ.get('AWAI_OLD_BIN', '/Users/junkawasaki/github/workspaces/claude/awaifs-handoff/awaifs-pr43')
if not (OLD and os.path.isfile(OLD) and os.access(OLD, os.X_OK)): OLD = None
def run_old(*a, **e): return subprocess.run([OLD, *a], capture_output=True, env=dict(os.environ, **e))
def check_old_compat(img, expected, label, **e):
    if not OLD: return
    v = run_old('verify', img, KEY, **e)
    shutil.rmtree(OUT, ignore_errors=True)
    p = run_old('restore', img, KEY, OUT, **e)
    t = tree(OUT) if os.path.isdir(OUT) else {}
    check('old binary compat: ' + label, v.returncode == 0 and p.returncode == 0 and t == expected, v.stderr, p.stderr)

# 1. Refusals on empty disk and folder drive.
empty_img = W + '/empty_gc'; format_(empty_img, 2)
check('compact empty disk refused', run('compact', empty_img, KEY).returncode == 1)
fdrv = W + '/folder_drv'; os.mkdir(fdrv)
check('compact folder refused', run('compact', fdrv, KEY).returncode == 1)

# 2. Steady-state auto-reuse: 16 overwrites of 1.2 MiB on an 8 MiB disk (~19.2 MiB written, > 2.4x disk size).
reuse = W + '/reuse'; format_(reuse, 8)
for f in os.listdir(SRC): os.remove(SRC + '/' + f)
put('keep', b'steady-data-' * 30000)
ends_seen = []
for n in range(1, 17):
    put('churn', r.randbytes(1200000))
    p = save(reuse, n)
    check('steady-state reuse save', p.returncode == 0 and p.stdout.startswith(b'%d ' % n), n, p.stderr)
    ends_seen.append(disk_end_mark(reuse))
check('steady-state disk size fixed and stabilized', os.path.getsize(reuse) == 8 << 20 and max(ends_seen) < (7 << 20) and ends_seen[-1] < (5 << 20), ends_seen)
check('steady-state verify', run('verify', reuse, KEY).returncode == 0)
p, t = restored(reuse); check('steady-state restore', p.returncode == 0 and t == tree(SRC), p.stderr)
check_old_compat(reuse, tree(SRC), 'steady-state')
# Delete churn file and explicitly compact -> reclaims almost all space.
os.remove(SRC + '/churn')
check('save after delete', save(reuse, 17).returncode == 0)
pre_end = disk_end_mark(reuse)
pc = run('compact', reuse, KEY, '1')
check('explicit compact after delete', pc.returncode == 0 and disk_end_mark(reuse) < pre_end and disk_end_mark(reuse) < (1 << 20), pc.stdout, pc.stderr)
check('already compact is idempotent', run('compact', reuse, KEY, '1').returncode == 0 and b'already compact' in run('compact', reuse, KEY, '1').stdout)
p, t = restored(reuse); check('restore after delete+compact', p.returncode == 0 and t == tree(SRC), p.stderr)
check_old_compat(reuse, tree(SRC), 'after-delete-compact')

# 3. Prefix-preserving reuse (>60% live cold data + 10x 0.8 MiB hot churn on 8 MiB disk).
cold_img = W + '/cold_hot'; format_(cold_img, 8)
for f in os.listdir(SRC): os.remove(SRC + '/' + f)
put('cold', r.randbytes(5000000)); check('cold initial save', save(cold_img, 1).returncode == 0)
for n in range(2, 12):
    put('hot', r.randbytes(800000))
    p = save(cold_img, n)
    check('prefix-preserving hot save', p.returncode == 0, n, p.stderr)
check('prefix-preserving verify', run('verify', cold_img, KEY).returncode == 0)
p, t = restored(cold_img); check('prefix-preserving restore', p.returncode == 0 and t == tree(SRC), p.stderr)
check_old_compat(cold_img, tree(SRC), 'prefix-preserving')

# 4. Multi-commit retention (KEEP=3) + tags + links + old binary appending after compact.
keep_img = W + '/keep3'; format_(keep_img, 8)
for f in os.listdir(SRC): os.remove(SRC + '/' + f)
keep_trees = {}
for n in range(1, 7):
    put('x', r.randbytes(700000))
    ops_f = W + '/ops_keep'
    open(ops_f, 'wb').write(b'Ax\x00' + (SRC + '/x').encode() + b'\x00' + str(n * 1000).encode() + b'\x00420\x00Tx\x00tag' + str(n).encode() + b'\x00Tx\x00link:dest\x00')
    p = run('save', keep_img, KEY, ops_f, str(n))
    check('multi-commit save', p.returncode == 0, n, p.stderr)
    keep_trees[n] = tree(SRC)
pc = run('compact', keep_img, KEY, '3')
check('compact keep=3', pc.returncode == 0 and disk_end_mark(keep_img) < (3 << 20), pc.stdout, pc.stderr)
for n in (4, 5, 6):
    p, t = restored(keep_img, AWAI_SEQUENCE=str(n))
    check('kept commit restored', p.returncode == 0 and t == keep_trees[n], n, p.stderr)
    check_old_compat(keep_img, keep_trees[n], f'keep3-seq{n}', AWAI_SEQUENCE=str(n))
for n in (1, 2, 3):
    check('pruned commit gone', run('list', keep_img, KEY, AWAI_SEQUENCE=str(n)).returncode == 1, n)
check('tags preserved after compact', run('search', keep_img, KEY, '10', '', '', 'tag6').stdout == b'x\n')
check('links preserved after compact', run('links', keep_img, KEY, 'x', 'out', '1').stdout == b'1 dest\n')
if OLD:
    put('from_old', r.randbytes(300000))
    po = run_old('save-dir', keep_img, KEY, SRC, '7', '--remove')
    check('old binary saves onto compacted disk', po.returncode == 0, po.stderr)
    p, t = restored(keep_img); check('new binary reads after old save', p.returncode == 0 and t == tree(SRC), p.stderr)

# 5. Mode 2 compaction WITH non-empty Evacuation Pack + power-cut simulation across ALL 3 modes!
def test_compact_power_cuts(label, img, expected_trees, cmd_args, post_src_fn):
    before_c = open(img, 'rb').read()
    clog = W + '/clog_' + label
    if os.path.exists(clog): os.remove(clog)
    p = run(*cmd_args, DYLD_INSERT_LIBRARIES=LOG, IMG=img, LOG_TO=clog)
    check('compact log run: ' + label, p.returncode == 0, p.stderr)
    raw_c, cops, cat = open(clog, 'rb').read(), [], 0
    while cat < len(raw_c):
        op, where, n = struct.unpack_from('<qqq', raw_c, cat)
        cops.append((op, where, raw_c[cat + 24:cat + 24 + n]))
        cat += 24 + n
    mid_step3_img = None
    for i in range(len(cops) + 1):
        for lost in (0, 0.1, 0.5, 0.9, 1):
            image = bytearray(before_c)
            sync = max([k for k in range(i) if cops[k][0] == 2], default=-1)
            for k in range(i):
                op, where, data = cops[k]
                if op != 1: continue
                for o in range(0, len(data), 512):
                    if k < sync or r.random() >= lost:
                        image[where + o:where + min(o + 512, len(data))] = data[o:o + 512]
            if mid_step3_img is None and lost == 0 and image[3 * 4096:3 * 4096 + 8] == b'AWAIGC01' and image[4 * 4096:4 * 4096 + 8] == b'AWAIGC01':
                # Capture a state right after Step 3a starts overwriting dest_at (journal active in both Units 3 & 4)
                dest_at = struct.unpack_from('<q', image, 3 * 4096 + 24)[0]
                if image[dest_at:dest_at + 4096] != before_c[dest_at:dest_at + 4096]:
                    mid_step3_img = bytes(image)
            open(STATE, 'wb').write(image)
            v = run('verify', STATE, KEY)
            q, t = restored(STATE)
            ok = v.returncode == 0 and q.returncode == 0 and any(t == et for et in expected_trees)
            check('compact power cut: ' + label, ok, i, lost, v.stderr, q.stderr)
            if r.random() < .25:
                post_src_fn()
                s = save(STATE, 99)
                q2, t2 = restored(STATE)
                check('save after compact power cut: ' + label, s.returncode == 0 and q2.returncode == 0 and t2 == tree(SRC), i, lost, s.stderr, q2.stderr)
                if OLD and s.returncode == 0:
                    check_old_compat(STATE, tree(SRC), 'recovered-' + label)
    return mid_step3_img

# 5a. Mode 1 full compaction power cuts
m1_img = W + '/m1_pcut'; format_(m1_img, 4)
for f in os.listdir(SRC): os.remove(SRC + '/' + f)
put('f', r.randbytes(450000)); save(m1_img, 1, AWAI_NO_AUTO_COMPACT='1')
put('f', r.randbytes(450000)); save(m1_img, 2, AWAI_NO_AUTO_COMPACT='1')
m1_tree = tree(SRC)
m1_mid = test_compact_power_cuts('mode1', m1_img, [m1_tree], ['compact', m1_img, KEY, '1'], lambda: put('f', b'post-m1'))

# 5b. Mode 2 compaction WITH non-empty Evacuation Pack power cuts
m2_img = W + '/m2_pcut'; format_(m2_img, 4)
for f in os.listdir(SRC): os.remove(SRC + '/' + f)
put('k1', r.randbytes(300000)); put('d1', r.randbytes(1500000)); save(m2_img, 1, AWAI_NO_AUTO_COMPACT='1')
os.remove(SRC + '/d1'); put('k2', r.randbytes(1050000)); save(m2_img, 2, AWAI_NO_AUTO_COMPACT='1')
m2_tree = tree(SRC)
m2_mid = test_compact_power_cuts('mode2', m2_img, [m2_tree], ['compact', m2_img, KEY, '1'], lambda: put('k1', b'post-m2'))

# 5c. Prefix-preserving auto-compaction + save power cuts
px_img = W + '/px_pcut'; format_(px_img, 4)
for f in os.listdir(SRC): os.remove(SRC + '/' + f)
put('cold', r.randbytes(2200000)); save(px_img, 1)
put('hot', r.randbytes(400000)); save(px_img, 2)
put('hot', r.randbytes(400000)); save(px_img, 3)
px_before = tree(SRC)
put('hot', r.randbytes(400000)); px_after = tree(SRC)
test_compact_power_cuts('prefix-auto', px_img, [px_before, px_after], ['save-dir', px_img, KEY, SRC, '4', '--remove'], lambda: put('hot', b'post-px'))

# 6. Damage BEFORE, DURING, and AFTER compaction.
# 6a. Damage BEFORE compaction: flip a bit in a live block -> compact fails closed and leaves committed disk untouched.
dmg_pre2 = W + '/dmg_pre2'; format_(dmg_pre2, 4)
for f in os.listdir(SRC): os.remove(SRC + '/' + f)
put('a', r.randbytes(400000)); save(dmg_pre2, 1, AWAI_NO_AUTO_COMPACT='1')
put('b', r.randbytes(400000)); save(dmg_pre2, 2, AWAI_NO_AUTO_COMPACT='1')
b_hash = tree(SRC)['b']
pre2_end = disk_end_mark(dmg_pre2)
orig_pre2 = bytearray(open(dmg_pre2, 'rb').read())
# Corrupt a byte in pack 1 (live 'a' data at unit 9)
orig_pre2[9 * 4096 + 128] ^= 0x01
open(dmg_pre2, 'wb').write(orig_pre2)
pc_dmg = run('compact', dmg_pre2, KEY, '1')
after_pre2 = open(dmg_pre2, 'rb').read()
q_dmg, t_dmg = restored(dmg_pre2)
check('damaged disk refuses compact fail-closed',
      pc_dmg.returncode == 1 and b'block-digest' in pc_dmg.stderr
      and after_pre2[:pre2_end] == bytes(orig_pre2[:pre2_end])
      and after_pre2[-4096:] == bytes(orig_pre2[-4096:])
      and after_pre2[3 * 4096:5 * 4096] == bytes(8192)
      and t_dmg.get('b') == b_hash and 'a' not in t_dmg,
      pc_dmg.returncode, pc_dmg.stderr, q_dmg.returncode)

# 6b. Damage DURING compaction (using captured mid-Step-3 states with active journals in Units 3 & 4).
for jlabel, mid, exp_tree in (('mode1', m1_mid, m1_tree), ('mode2', m2_mid, m2_tree)):
    check('captured mid-step3 journal: ' + jlabel, mid is not None)
    if mid is None: continue
    # Flip 1 bit in Unit 3 -> Unit 4 backup serves!
    b1 = bytearray(mid); b1[3 * 4096 + 10] ^= 1; open(STATE, 'wb').write(b1)
    q, t = restored(STATE); check('mid-compact unit 4 backup serves: ' + jlabel, q.returncode == 0 and t == exp_tree, q.stderr)
    # Zero Unit 3 -> Unit 4 backup serves!
    b2 = bytearray(mid); b2[3 * 4096:4 * 4096] = bytes(4096); open(STATE, 'wb').write(b2)
    q, t = restored(STATE); check('mid-compact zeroed unit 3 recovers: ' + jlabel, q.returncode == 0 and t == exp_tree, q.stderr)
    # Flip 1 bit in BOTH Unit 3 and Unit 4 -> fails closed (no wrong bytes)
    b3 = bytearray(mid); b3[3 * 4096 + 10] ^= 1; b3[4 * 4096 + 10] ^= 1; open(STATE, 'wb').write(b3)
    q, t = restored(STATE); check('mid-compact both journals damaged fails closed: ' + jlabel, q.returncode != 0 or t == exp_tree, q.stderr)
    # Flip 1 bit in staged / manifest region -> fails closed!
    stage_at = struct.unpack_from('<q', mid, 3 * 4096 + 72)[0]
    b4 = bytearray(mid); b4[stage_at + 16] ^= 1; open(STATE, 'wb').write(b4)
    q, t = restored(STATE); check('mid-compact damaged stage fails closed: ' + jlabel, q.returncode == 1, q.stderr)

# 6c. Damage AFTER compaction: random bit flips, label 0 zeroed, both labels zeroed, head record mutated, truncated.
after_c = open(m2_img, 'rb').read()
c_used = disk_end_mark(m2_img)
c_heads = [at for at in range(32768, c_used, 4096) if after_c[at:at + 8] == b'AWAIREC1']
for _ in range(80):
    img_d = bytearray(after_c)
    o = r.choice([r.randrange(32768, c_used), r.choice(c_heads) + r.randrange(256), r.choice([0, 4096, 8192, 12288, 16384, len(after_c) - 4096]) + r.randrange(256)])
    img_d[o] ^= 1 << r.randrange(8)
    open(STATE, 'wb').write(img_d)
    p, t = restored(STATE)
    check('post-compact one bit', p.returncode >= 0 and (t == m2_tree if p.returncode == 0 else p.stderr != b''), p.returncode, p.stderr[-120:])
img_l = bytearray(after_c); img_l[0:4096] = bytes(4096); open(STATE, 'wb').write(img_l)
p, t = restored(STATE); check('post-compact label 1 serves', p.returncode == 0 and t == m2_tree, p.stderr)
img_l[-4096:] = bytes(4096); open(STATE, 'wb').write(img_l)
check('post-compact both labels bad', run('verify', STATE, KEY).returncode == 1)
for h in c_heads:
    img_h = bytearray(after_c); img_h[h + 230] ^= 1; open(STATE, 'wb').write(img_h)
    check('post-compact changed record noticed', run('verify', STATE, KEY).returncode != 0, h)
open(STATE, 'wb').write(after_c[:c_used]); check('post-compact truncated refused', run('verify', STATE, KEY).returncode == 1)

# 7. Two writers racing at once: (a) two concurrent savers, (b) concurrent save vs compact.
race_img = W + '/race'; format_(race_img, 8)
SRC2 = W + '/src2'; os.mkdir(SRC2)
for f in os.listdir(SRC): os.remove(SRC + '/' + f)
put('base', r.randbytes(1500000)); save(race_img, 1)
valid_race_trees = [tree(SRC)]
for trial in range(10):
    put('base', r.randbytes(1200000)); t1 = tree(SRC)
    open(SRC2 + '/base', 'wb').write(r.randbytes(1200000)); t2 = tree(SRC2)
    valid_race_trees.extend([t1, t2])
    if trial % 2 == 0:
        p1 = subprocess.Popen([B, 'save-dir', race_img, KEY, SRC, str(20 + trial), '--remove'], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        p2 = subprocess.Popen([B, 'save-dir', race_img, KEY, SRC2, str(20 + trial), '--remove'], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    else:
        p1 = subprocess.Popen([B, 'save-dir', race_img, KEY, SRC, str(20 + trial), '--remove'], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        p2 = subprocess.Popen([B, 'compact', race_img, KEY, '1'], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    o1, e1 = p1.communicate(); o2, e2 = p2.communicate()
    ok_codes = (p1.returncode == 0 or b'in use' in e1) and (p2.returncode == 0 or b'in use' in e2) and (p1.returncode == 0 or p2.returncode == 0)
    v = run('verify', race_img, KEY); q, t = restored(race_img)
    check('concurrent writer race', ok_codes and v.returncode == 0 and q.returncode == 0 and any(t == vt for vt in valid_race_trees), trial, p1.returncode, p2.returncode, e1, e2, v.stderr)

# 8. SIGKILL during compaction and auto-compacting save, verifying clean recovery & subsequent save.
kill_img = W + '/kill_gc'; format_(kill_img, 16)
for f in os.listdir(SRC): os.remove(SRC + '/' + f)
put('a', r.randbytes(3500000)); save(kill_img, 1, AWAI_NO_AUTO_COMPACT='1')
put('a', r.randbytes(3500000)); save(kill_img, 2, AWAI_NO_AUTO_COMPACT='1')
put('a', r.randbytes(3500000)); save(kill_img, 3, AWAI_NO_AUTO_COMPACT='1')
kill_base = open(kill_img, 'rb').read()
kill_tree = tree(SRC)
for trial in range(12):
    open(kill_img, 'wb').write(kill_base)
    proc = subprocess.Popen([B, 'compact', kill_img, KEY, '1'], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    time.sleep(0.002 * (trial + 1))
    if proc.poll() is None:
        proc.send_signal(signal.SIGKILL)
    proc.wait()
    v = run('verify', kill_img, KEY); q, t = restored(kill_img)
    check('SIGKILL compact recovers', v.returncode == 0 and q.returncode == 0 and t == kill_tree, trial, v.stderr, q.stderr)
    put('extra', b'after-kill-%d' % trial)
    s = save(kill_img, 50 + trial)
    q2, t2 = restored(kill_img)
    check('save after SIGKILL compact', s.returncode == 0 and q2.returncode == 0 and t2 == tree(SRC), trial, s.stderr, q2.stderr)
    os.remove(SRC + '/extra')

shutil.rmtree(OUT, ignore_errors=True)
print({**done}, 'bad', bad)
sys.exit(bad > 0)
