#!/usr/bin/env python3
"""AWAI-4418: `serve`, `ask` and `grep`, with made-up data in a new directory.   native/serve_test.py AWAIFS NEW-DIR [SEED]

Saves, removes and tags files at random and compares what the resident program says with a model, with room for all the text in
memory and for none; ends it, its parts and those that ask at bad moments; and damages what it reads."""
import os, random, re, shutil, signal, socket, subprocess, sys, tempfile, threading, time
B, W = os.path.abspath(sys.argv[1]), os.path.realpath(sys.argv[2]); seed = int((sys.argv + ['1'])[3]); r = random.Random(seed)
os.mkdir(W); open(W + '/key', 'wb').write(r.randbytes(32)); SD = tempfile.mkdtemp(prefix='a'); S = SD + '/s'
bad = done = 0
def check(what, ok, *more):
    global bad, done
    done += 1
    if not ok: bad += 1; print('BAD', what, *[str(m)[:300] for m in more])
def run(*a, **k): return subprocess.run([B, *a], capture_output=True, stdin=subprocess.DEVNULL, **k)
def ask(*a, **k): return run('ask', S, *a, **k)
def serve(drive, room='512'):
    p = subprocess.Popen([B, 'serve', drive, W + '/key', S], env={**os.environ, 'AWAI_CACHE_MIB': room}, stderr=subprocess.DEVNULL)
    for _ in range(200):
        if os.path.exists(S) and ask('find', '/').returncode == 0: return p
        time.sleep(.05)
    raise SystemExit('it did not start')
def stop(p): check('stop', ask('stop').returncode == 0); p.wait(5); check('its socket is gone', not os.path.exists(S))
def child(p): return [int(x) for x in subprocess.run(['pgrep', '-P', str(p.pid)], capture_output=True, text=True).stdout.split()]

WORDS = ['needle', 'neédle', 'あい', '😀', 'xy', 'q', 'long words in a row', 'tab\there', 'a' * 70]
def body():
    k = r.choice([0, 1, 2, 5, 40, 500, 512, 513, 3000, 65535, 65536, 65537, 262104, 262105, 300000])
    b = bytearray(r.choice([r.randbytes(k), b''.join(r.choice([b'ab', b'c ', b'\n', b'ne', b'dle', 'あ'.encode()]) for _ in range(k))[:k]]))
    for _ in range(r.randrange(4)):
        w = r.choice(WORDS).encode(); at = r.choice([0, max(0, k - len(w)), r.randrange(k + 1), 262104 - 3, 65536 - 2, 32768])
        if at <= k: b[at:at] = w
    return bytes(b)
def grep_model(files, w): return sorted(n for n, b in files.items() if w in b)
def lines_model(files, w):
    o = []
    for n in sorted(files):
        b = files[n]
        if w not in b: continue
        if b'\0' in b: o.append(n.encode() + b': binary'); continue
        ls = b.split(b'\n')
        o += [n.encode() + b':%d:' % (i + 1) + l for i, l in enumerate(ls) if w in l]
    return o
def same_answers(files, tags, where, uncached=False):
    for w in [x.encode() for x in WORDS] + [b'nothing like it', b'\xff\xfe', b'b', b'c ab']:
        p = ask('grep', 'names', w); check('grep names', p.returncode == 0 and p.stdout.decode().splitlines() == grep_model(files, w), where, w, p.stderr, set(p.stdout.decode().splitlines()) ^ set(grep_model(files, w)))
        if not uncached: p = ask('grep', 'lines', w); check('grep lines', p.returncode == 0 and p.stdout.split(b'\n')[:-1] == lines_model(files, w), where, w, p.stderr)
    p = ask('list'); check('list', [l.split(' ', 3)[3] for l in p.stdout.decode().splitlines()] == sorted(files), where)
    for t in ('red', 'link:x/a'): p = ask('search', '10000', '', '', t); check('search', p.stdout.decode().splitlines() == sorted(n for n, x in tags.items() if t in x), where, t, p.stderr)
    for n in sorted(files):
        p = ask('links', n, 'out', '9'); check('links out', p.stdout.decode().splitlines() == (['1 x/a'] if 'link:x/a' in tags.get(n, ()) else []), where, n, p.stdout)
    p = ask('links', 'x/a', 'in', '1'); check('links in', p.stdout.decode().splitlines() == sorted('1 ' + n for n, x in tags.items() if 'link:x/a' in x), where, p.stdout)
    for n in r.sample(sorted(files), min(8, len(files))): # the ends of files
        if len(files[n]) > 5 and all(c not in files[n][-5:] for c in b'\0\n'):
            w = files[n][-5:]; p = ask('grep', 'names', w); check('a file is found by its end', p.stdout.decode().splitlines() == grep_model(files, w), where, n, w)
    for n in r.sample(sorted(files), min(3, len(files))): p = ask('cat', n); check('cat', p.stdout == files[n], where, n)

def change(drive, files, tags, i, disk=False):
    ops = []; removed = r.sample(sorted(files), r.randrange(3)) if len(files) > 10 else []
    for n in removed: ops.append(f'R{n}\0'); del files[n]; tags.pop(n, None)
    for _ in range(r.randrange(1, 8)):
        n = f'{r.choice("xyz")}/{r.choice(["a", "b", "c d", "é"])}{r.randrange(12)}'
        if n in removed or any(o.startswith(f'A{n}\0') for o in ops): continue
        files[n] = body(); f = f'{W}/f{r.randrange(10**9)}'; open(f, 'wb').write(files[n]); ops.append(f'A{n}\0{f}\0{i}\x00420\0')
    for n in r.sample(sorted(files), min(4, len(files))):
        t = r.choice(['red', 'link:x/a', 'blueish'])
        if t in tags.get(n, ()): ops.append(f'U{n}\0{t}\0'); tags[n].discard(t)
        else: ops.append(f'T{n}\0{t}\0'); tags.setdefault(n, set()).add(t)
    open(W + '/ops', 'w').write(''.join(ops)); p = run('save', drive, W + '/key', W + '/ops', str(i)); check('save', p.returncode == 0, p.stderr)
for kind, room in (('folder', '512'), ('folder', '0'), ('disk', '512')):
    d, files, tags = f'{W}/{kind}{room}', {}, {}
    if kind == 'disk': run('format', d, '64')
    change(d, files, tags, 1); p = serve(d, room); check('only the owner can reach it', os.stat(S).st_mode & 0o77 == 0)
    for i in range(2, 22):
        change(d, files, tags, i); same_answers(files, tags, (kind, room, i), room == '0')
        if i % 5 == 0: # the holder is killed
            for c in child(p): os.kill(c, signal.SIGKILL)
            time.sleep(.3); same_answers(files, tags, (kind, 'killed', i), room == '0')
    stop(p)

# Those that ask: many at once; ones that leave; nonsense.
d = W + '/folder512'; p = serve(d); want = ask('list').stdout; out = []
ts = [threading.Thread(target=lambda: out.append(ask('list').stdout == want)) for _ in range(60)]; [t.start() for t in ts]; [t.join() for t in ts]
check('many at once', len(out) == 60 and all(out))
for junk in (b'', b'\0', b'list', b'list\0', b'x' * 70000, b'grep\0names\0' + b'y' * 65000 + b'\0'):
    c = socket.socket(socket.AF_UNIX); c.connect(S)
    try: c.sendall(junk); c.shutdown(socket.SHUT_WR); c.settimeout(5); check('a question without descriptors is not answered', c.recv(1) == b'', junk[:20])
    except OSError: pass
    c.close()
quiet = [socket.socket(socket.AF_UNIX) for _ in range(20)]; [c.connect(S) for c in quiet]
check('those that say nothing hold up no one', ask('list', timeout=5).stdout == want); [c.close() for c in quiet]
for _ in range(20):
    q = subprocess.Popen([B, 'ask', S, 'list'], stdout=subprocess.PIPE); q.stdout.read(10); q.kill(); q.wait(); q.stdout.close()
check('after those that left', ask('list').stdout == want)
for a in (['nope'], ['save', 'x', '1'], ['restore', W + '/no'], ['grep', 'names', ''], ['grep', 'other', 'x'], ['grep', 'names'], ['cat', 'no/such'], ['hash', '../x'], ['links', 'a', 'out']):
    q = ask(*a); check('refused', q.returncode == 1 and q.stderr, a, q)
check('nothing was written', not os.path.exists(W + '/no'))
check('a second is refused', run('serve', d, W + '/key', S).returncode == 1 and ask('list').stdout == want)
time.sleep(.5); check('no process is left over', len(child(p)) == 1 and all(not subprocess.run(['pgrep', '-P', str(c)], capture_output=True).stdout for c in child(p)), child(p))

# Two that save at once, while one asks.
def saver(k):
    for i in range(15):
        f = f'{W}/s{k}-{i}'; open(f, 'w').write(f'from {k} {i}'); open(f + '.ops', 'w').write(f'As/{k}-{i}\0{f}\x001\x00420\0')
        while run('save', d, W + '/key', f + '.ops', '99').returncode: pass
        q = ask('cat', f's/{k}-{i}'); check('a saved file is seen at once', q.stdout == f'from {k} {i}'.encode(), q)
ts = [threading.Thread(target=saver, args=(k,)) for k in range(2)]; [t.start() for t in ts]; [t.join() for t in ts]
check('both savers', len(ask('find', 's/').stdout.splitlines()) == 30)

# No plaintext beside the drive, and the service's end.
check('no plaintext', all(b'from 0 3' not in open(os.path.join(a, f), 'rb').read() for a, _, fs in os.walk(d) for f in fs) and os.listdir(SD) == ['s'])
p.kill(); p.wait(); time.sleep(1.5); check('the holder ends with its parent', ask('list').returncode != 0)
p = serve(d); check('it starts over a socket left behind', ask('list').returncode == 0); stop(p)
check('a wrong key', run('serve', d, W + '/ops', S).returncode == 1 and not os.path.exists(S), os.listdir(SD))
os.mkdir(W + '/empty'); check('no drive there', run('serve', W + '/empty', W + '/key', S).returncode == 1); check('socket taken away', not os.path.exists(S))
open(W + '/wrong', 'wb').write(r.randbytes(32)); check('another key', run('serve', d, W + '/wrong', S).returncode == 1 and not os.path.exists(S))
check('a file is not taken for a socket', run('serve', d, W + '/key', W + '/key').returncode == 1 and os.path.getsize(W + '/key') == 32)

# Damage: never a wrong answer that looks whole.
d = W + '/folder0'; right = {n: run('grep', d, W + '/key', 'names', n).stdout for n in ('needle', 'q')}; packs = [f'{d}/blocks/{f}' for f in sorted(os.listdir(d + '/blocks'))]
for i in range(25):
    f = r.choice(packs); whole = open(f, 'rb').read(); b = bytearray(whole); b[r.randrange(len(b))] ^= 1 << r.randrange(8); open(f, 'wb').write(b)
    for n, x in right.items():
        q = run('grep', d, W + '/key', 'names', n); check('damage is noticed', q.returncode != 0 or q.stdout == x, f, q.returncode); check('and no answer is wrong', set(q.stdout.splitlines()) <= set(x.splitlines()))
    if i % 8 == 0:
        p = subprocess.Popen([B, 'serve', d, W + '/key', S], stderr=subprocess.DEVNULL); time.sleep(1)
        q = ask('grep', 'names', 'q'); check('damage is noticed by a holder', q.returncode != 0 or q.stdout == right['q']); ask('stop'); p.kill(); p.wait(); time.sleep(.7)
    open(f, 'wb').write(whole)
shutil.rmtree(W); shutil.rmtree(SD); print(seed, done, 'checks,', bad, 'bad'); sys.exit(bad > 0)
