#!/usr/bin/env python3
"""AWAI-4414: the disk format, with made-up data in a new directory.

  native/disk_test.py AWAIFS LOG.dylib NEW-DIR [SEED]      (clang -dynamiclib native/disk_log.c -o LOG.dylib)

Power cuts: what was written before the last sync is there; of what was written after, any of the 512-byte parts.
Damage: whatever is changed, what is read is right, or the program says that it is not."""
import hashlib, os, random, shutil, struct, subprocess, sys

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
shutil.rmtree(OUT, ignore_errors=True)
print({**done}, 'bad', bad)
sys.exit(bad > 0)
