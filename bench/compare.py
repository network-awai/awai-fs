#!/usr/bin/env python3
"""AWAI-4404 (F8): awai-graph-v1 beside other encrypted stores, on the same synthetic data.

  bench/compare.py TOOLS WORK RUNS OUT.jsonl [TOOL ...]

TOOLS holds restic, kopia and wnfsbench; `ipfs` and `clojure` come from PATH, and awai is bench/compile.mts's output.
Each step is one process, timed from start to exit, except cryptomator (its JVM start is left out) and awai-resident
(saves go to a process that is already running). A step waits for
the load to fall below QUIET_LOAD (default 8) and stops everything below 50 GB free. SMALL_ONLY=1 leaves out the 256 MiB file, BIG_ONLY=1 the small ones. Every restore is compared with
the original, byte for byte. Failures and timeouts are recorded as such, never as 0.
Kubo does not encrypt. The rs-wnfs and cryptomator programs here never ask for a flush to disk; the others do what they do by default.
"""
import json, os, shutil, subprocess, sys, tempfile, time
tools, work, runs, out = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
only = sys.argv[5:] or ['awai', 'restic', 'kopia', 'kubo', 'cryptomator', 'rs-wnfs']
here = os.path.dirname(os.path.abspath(__file__))
LIMIT = 900
env = dict(os.environ, RESTIC_PASSWORD='bench', KOPIA_PASSWORD='bench', KOPIA_CHECK_FOR_UPDATES='false', TMPDIR=work)

def quiet():
    if shutil.disk_usage('/').free < 50e9: sys.exit('stopping: less than 50 GB free')
    while os.getloadavg()[0] >= float(os.environ.get('QUIET_LOAD', 8)): time.sleep(5)
def run(cmd, **more):
    return subprocess.run(cmd, env=dict(env, **more), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=LIMIT, check=True, text=True).stdout
def size(d): return sum(os.path.getsize(os.path.join(b, f)) for b, _, fs in os.walk(d) for f in fs)
def warm(d):
    """Reads the data, so that no tool pays for getting it off the disk."""
    for b, _, fs in os.walk(d):
        for f in fs:
            with open(os.path.join(b, f), 'rb') as h: h.read()
def make(name, files, length):
    root = os.path.join(work, 'data', name)
    if not os.path.isdir(root):
        for i in range(files):
            d = os.path.join(root, 'd%d' % (i % 100)); os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, 'f%d' % i), 'wb') as f: f.write(os.urandom(length))
    return root

class Tool:
    """store = this tool's repository; save/restore take a plain directory."""
    def __init__(self, name): self.name, self.store = name, os.path.join(work, 'store')
    def init(self): pass
    def end(self): pass
    def update(self, src, changed): return self.save(src) # tools that can be told which file changed override this
class Awai(Tool):
    js = os.path.join(here, '..', '.agent-output', 'compiled', 'graph.cjs')
    def save(self, src): run(['node', '--no-warnings', self.js, 'save-dir', self.store, src])
    def restore(self, to): run(['node', '--no-warnings', self.js, 'restore-dir', self.store, to])
    def update(self, src, changed): run(['node', '--no-warnings', self.js, 'save-file', self.store, src, changed])
class Resident(Awai):
    """awai already running, as a user would leave it: its start is not timed, but reported by itself. curl asks it."""
    process = None
    def init(self):
        self.private = tempfile.mkdtemp(dir='/tmp'); self.socket = self.private + '/s'; start = time.monotonic()
        self.process = subprocess.Popen(['node', '--no-warnings', self.js, 'serve', self.store, self.src, self.socket], stdout=subprocess.PIPE, text=True)
        if not self.process.stdout.readline(): raise subprocess.CalledProcessError(1, 'serve')
        print({'resident started in ms': round((time.monotonic() - start) * 1000)}, flush=True)
    def ask(self, **what):
        return json.loads(run(['curl', '-sS', '--fail-with-body', '--unix-socket', self.socket, 'http://localhost/', '-d', json.dumps(what)]))['changed']
    def save(self, src): self.ask(op='save')
    def update(self, src, changed): assert self.ask(op='save-file', path=changed) == 1
    def end(self):
        if self.process: self.process.kill(); self.process.wait(); shutil.rmtree(self.private)
class Native(Tool):
    """The program built by native/build.mts (AWAI-4403), from a fresh start each time. $AWAI_NATIVE names it."""
    def n(self, *a): return run([os.environ['AWAI_NATIVE'], a[0], self.store, work + '/native-key', *a[1:]], AWAI_THREADS='8')
    def init(self):
        with open(work + '/native-key', 'wb') as f: f.write(os.urandom(32))
    def save(self, src): self.n('save-dir', src, '0')
    def restore(self, to): self.n('restore', to)
    def update(self, src, changed):
        path = os.path.join(src, changed)
        with open(work + '/native-ops', 'wb') as f: f.write(b'\0'.join([b'A' + changed.encode(), path.encode(), b'%d' % (os.stat(path).st_mtime_ns // 1000000), b'420', b'']))
        self.n('save', work + '/native-ops', '0')
class Restic(Tool):
    def r(self, *a, **k): return run([tools + '/restic', '-q', '-r', self.store, '--cache-dir', work + '/cache', *a], **k)
    def init(self): self.r('init')
    def save(self, src): self.r('backup', src)
    def restore(self, to): self.r('restore', 'latest:' + self.src, '--target', to)
class Kopia(Tool):
    def k(self, *a): return run([tools + '/kopia', '--config-file', work + '/kopia.config', '--log-dir', work + '/kopia-log', *a], KOPIA_CACHE_DIRECTORY=work + '/cache')
    def init(self): os.makedirs(self.store); self.k('repository', 'create', 'filesystem', '--path', self.store)
    def save(self, src): self.id = json.loads(self.k('snapshot', 'create', src, '--json', '--no-progress'))['rootEntry']['obj']
    def restore(self, to): self.k('snapshot', 'restore', self.id, to, '--no-progress')
class Kubo(Tool):
    def i(self, *a): return run(['ipfs', *a], IPFS_PATH=self.store)
    def init(self): self.i('init', '--empty-repo')
    def save(self, src): self.id = self.i('add', '-r', '-Q', '--offline', src).strip().splitlines()[-1]
    def restore(self, to): self.i('get', '--offline', '-o', to, self.id)
class Wnfs(Tool):
    def w(self, *a): run([tools + '/wnfsbench', a[0], work + '/wnfs.json', self.store, *a[1:]])
    def save(self, src): self.w('save', src)
    def restore(self, to): self.w('restore', to)
    def update(self, src, changed): self.w('update', src, changed)
class Cryptomator(Tool):
    def c(self, op, d):
        text = run(['clojure', '-Sdeps', '{:paths [] :deps {org.cryptomator/cryptofs {:mvn/version "2.9.0"} org.slf4j/slf4j-nop {:mvn/version "2.0.16"}}}', '-M', here + '/Cryptofs.clj', op, self.store, d])
        return float(text.split('ms')[-1])
    def save(self, src): return self.c('save', src)
    def restore(self, to): return self.c('restore', to)
    def update(self, src, changed):
        one = os.path.join(work, 'one'); shutil.rmtree(one, ignore_errors=True); os.makedirs(os.path.dirname(os.path.join(one, changed)))
        shutil.copy2(os.path.join(src, changed), os.path.join(one, changed)); return self.c('save', one)
make_tool = {'awai': Awai, 'awai-resident': Resident, 'awai-native': Native, 'restic': Restic, 'kopia': Kopia, 'kubo': Kubo, 'rs-wnfs': Wnfs, 'cryptomator': Cryptomator}

os.makedirs(work, exist_ok=True)
data = {} if os.environ.get('SMALL_ONLY') else {'one 256 MiB file': make('big', 1, 268435456)}
if not os.environ.get('BIG_ONLY'): data['10,000 files of 4 KiB'] = make('small', 10000, 4096)
for number in range(runs):
    for dataset, src in data.items():
        for name in only[number % len(only):] + only[:number % len(only)]: # nobody always goes first
            for d in ['store', 'cache', 'restored', 'kopia.config', 'kopia-log', 'one']:
                p = os.path.join(work, d); shutil.rmtree(p, ignore_errors=True) if os.path.isdir(p) else os.path.exists(p) and os.remove(p)
            tool = make_tool[name](name); tool.src = src
            def step(what, f):
                quiet(); load = os.getloadavg()[0]; start = time.monotonic()
                row = {'run': number + 1, 'tool': name, 'data': dataset, 'step': what, 'load1': round(load, 1)}
                try:
                    inner = f(); row['ms'] = round(inner if inner is not None else (time.monotonic() - start) * 1000)
                except subprocess.TimeoutExpired: row['ms'] = 'unknown'; row['why'] = 'over %d s' % LIMIT
                except subprocess.CalledProcessError as e: row['ms'] = 'unknown'; row['why'] = ((e.stdout or '') + (e.stderr or ''))[-400:]
                return row
            def record(row):
                with open(out, 'a') as f: f.write(json.dumps(row) + '\n')
                print(row, flush=True); return row['ms'] != 'unknown'
            try: tool.init()
            except subprocess.CalledProcessError as e: tool.end(); record({'tool': name, 'step': 'init', 'ms': 'unknown', 'why': ((e.stdout or '') + (e.stderr or ''))[-400:]}); continue
            warm(src)
            row = step('save', lambda: tool.save(src)); row['storedBytes'] = size(tool.store) if os.path.isdir(tool.store) else 'unknown'
            if not record(row): tool.end(); continue
            row = step('restore', lambda: tool.restore(os.path.join(work, 'restored')))
            if row['ms'] != 'unknown' and subprocess.run(['diff', '-rq', src, os.path.join(work, 'restored')], stdout=subprocess.DEVNULL).returncode:
                row.update(ms='unknown', why='restored data differs')
            record(row)
            if name not in ('cryptomator', 'rs-wnfs'): # these have no "save again" that skips unchanged files
                before = size(tool.store); row = step('save again, unchanged', lambda: tool.save(src)); row['addedBytes'] = size(tool.store) - before; record(row)
            if dataset.startswith('10,000'):
                changed = 'd7/f507'
                with open(os.path.join(src, changed), 'wb') as f: f.write(os.urandom(4096))
                record(step('save one named file', lambda: tool.update(src, changed))) if name in ('awai', 'awai-resident', 'awai-native', 'cryptomator', 'rs-wnfs') else None
                if name not in ('cryptomator', 'rs-wnfs'):
                    with open(os.path.join(src, changed), 'wb') as f: f.write(os.urandom(4096))
                    record(step('find and save one changed file', lambda: tool.save(src)))
            tool.end()
