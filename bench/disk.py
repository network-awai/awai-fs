#!/usr/bin/env python3
"""AWAI-4414: an AwaiFS disk beside APFS, with made-up data.

  bench/disk.py AWAIFS NEW-DIR RUNS OUT.jsonl

awaifs: a formatted file. apfs: a directory of this Mac's own disk. apfs-image, apfs-encrypted: APFS in a disk image, the
second with the image encrypted (AES-256). Files go to APFS with `cp -Rp` (`rsync -a` to update), then everything is flushed
with F_FULLFSYNC, as awaifs does. Nothing is flushed after reading back. On one APFS disk `cp` may share the blocks and copy nothing (apfs). Every copy is compared with what was saved."""
import fcntl, json, os, random, shutil, statistics, subprocess, sys, time

B, W, runs, out = os.path.abspath(sys.argv[1]), os.path.realpath(sys.argv[2]), int(sys.argv[3]), os.path.abspath(sys.argv[4])
os.mkdir(W)
r, MNT, KEY = random.Random(1), W + '/mnt', W + '/key'
os.mkdir(MNT); open(KEY, 'wb').write(os.urandom(32))
if shutil.disk_usage(W).free < 40e9: sys.exit('too little free space')


def run(*a, stdin=None): return subprocess.run(a, check=True, capture_output=True, input=stdin).stdout
def timed(f):
    s = time.perf_counter(); f(); return round((time.perf_counter() - s) * 1000)
def fill(name, files):
    for path, data in files:
        os.makedirs(os.path.dirname(f'{W}/{name}/{path}'), exist_ok=True); open(f'{W}/{name}/{path}', 'wb').write(data)
words = [''.join(r.choices('abcdefghijklmnopqrstuvwxyz', k=r.randrange(3, 9))) for _ in range(4000)]
fill('text', ((f't{i}', (' '.join(r.choices(words, k=650000)).encode() * 2)[:4 << 20]) for i in range(16)))
fill('big', [('f', r.randbytes(64 << 20))])
fill('small', ((f'{i % 100:02}/{i}', r.randbytes(4096)) for i in range(10000)))


def flush(path):
    os.sync(); f = os.open(path, os.O_RDONLY); fcntl.fcntl(f, 51); os.close(f)
class Awai:
    def __init__(self): self.img = W + '/awai'; run(B, 'format', self.img, '300')
    def save(self, src, n): run(B, 'save-dir', self.img, KEY, src, str(n))
    def load(self, to): run(B, 'restore', self.img, KEY, to)
    def used(self): return os.stat(self.img).st_blocks * 512
    def end(self): os.remove(self.img)
class Apfs:
    image, secret = False, None
    def __init__(self):
        self.root = W + '/apfs'
        if self.image:
            self.root, self.img = MNT, W + '/i.dmg'
            enc = ['-encryption', 'AES-256', '-stdinpass'] if self.secret else []
            run('hdiutil', 'create', '-size', '300m', '-fs', 'APFS', '-layout', 'NONE', '-type', 'UDIF', '-volname', 'awaitest', *enc, self.img, stdin=self.secret)
            run('hdiutil', 'attach', '-nobrowse', '-noverify', '-mountpoint', MNT, *(['-stdinpass'] if self.secret else []), self.img, stdin=self.secret)
        else: os.mkdir(self.root)
    def save(self, src, n):
        run('rsync', '-a', src + '/', self.root + '/d/') if n > 1 else run('cp', '-Rp', src, self.root + '/d'); flush(self.root)
    def load(self, to): run('cp', '-R', self.root + '/d', to)
    def used(self): return sum(os.lstat(os.path.join(b, f)).st_blocks * 512 for b, _, fs in os.walk(self.root + '/d') for f in fs)
    def end(self):
        if not self.image: return shutil.rmtree(self.root)
        for _ in range(5):
            if subprocess.run(['hdiutil', 'detach', MNT], capture_output=True).returncode == 0: break
            time.sleep(1)
        os.remove(self.img)
class Image(Apfs): image = True
class Encrypted(Image): secret = b'bench\0'
TOOLS = {'awaifs': Awai, 'apfs': Apfs, 'apfs-image': Image, 'apfs-encrypted': Encrypted}
rows = []
for n in range(runs):
    for tool in (list(TOOLS) if n % 2 == 0 else list(TOOLS)[::-1]):
        for data in ('text', 'big', 'small'):
            src, to, d = f'{W}/{data}', W + '/back', TOOLS[tool]()
            try:
                row = {'run': n, 'tool': tool, 'data': data, 'load': round(os.getloadavg()[0], 1), 'save': timed(lambda: d.save(src, 1)), 'bytes': 0}
                row['bytes'] = d.used()
                row['again'] = timed(lambda: d.save(src, 2))
                row['restore'] = timed(lambda: d.load(to))
                row['same'] = subprocess.run(['diff', '-rq', src, to], capture_output=True).returncode == 0
                shutil.rmtree(to)
                if data == 'small':
                    open(src + '/00/0', 'wb').write(os.urandom(4096)); row['one'] = timed(lambda: d.save(src, 3))
            finally: d.end()
            rows.append(row); open(out, 'a').write(json.dumps(row) + '\n')
for data in ('text', 'big', 'small'):
    for tool in TOOLS:
        x = [q for q in rows if q['tool'] == tool and q['data'] == data]
        print(f'{data:6}{tool:15}', *(f"{k} {statistics.median(q[k] for q in x):.0f} ({min(q[k] for q in x)}-{max(q[k] for q in x)})" for k in ('save', 'restore', 'again', 'one') if k in x[0]), f"{x[0]['bytes'] / 1e6:.1f} MB", 'same' if all(q['same'] for q in x) else 'DIFFERENT')

# Damage: 16 bytes of a file's contents are changed on the disk.
for tool in TOOLS:
    if tool in ('apfs', 'apfs-encrypted'): continue # what is on them cannot be found from outside
    d = TOOLS[tool](); d.save(W + '/big', 1)
    if tool == 'awaifs': img, at = d.img, 33 << 20
    else:
        run('hdiutil', 'detach', MNT); img = d.img
        at = open(img, 'rb').read().find(open(W + '/big/f', 'rb').read()[8 << 20:(8 << 20) + 64])
        assert at > 0
    with open(img, 'r+b') as f: f.seek(at); f.write(bytes(16))
    if tool != 'awaifs': run('hdiutil', 'attach', '-nobrowse', '-noverify', '-mountpoint', MNT, img)
    p = subprocess.run([B, 'restore', img, KEY, W + '/back'] if tool == 'awaifs' else ['cp', '-R', MNT + '/d', W + '/back'], capture_output=True)
    same = os.path.exists(W + '/back/f') and open(W + '/back/f', 'rb').read() == open(W + '/big/f', 'rb').read()
    print('damage', tool, 'exit', p.returncode, 'contents right' if same else 'contents wrong or not given', p.stderr[:120])
    open(out, 'a').write(json.dumps({'damage': tool, 'exit': p.returncode, 'same': same, 'given': os.path.exists(W + '/back/f')}) + '\n')
    shutil.rmtree(W + '/back', ignore_errors=True); d.end()
shutil.rmtree(W)
