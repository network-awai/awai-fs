#!/usr/bin/env python3
"""AWAI-4411: compressible data, 64 MiB of it, with the native program and other stores.

  bench/text.py AWAIFS TOOLS WORK RUNS OUT.jsonl

Two made-up kinds: words (random words, hard to compress) and log (lines like a server's log, easy). Each step is one
process, timed from start to exit; every restore is compared byte for byte. Kopia has no compression unless told, so it
is measured with each of its fast kinds, and without. The order of the tools turns round with every run.
TOOLS holds kopia, restic and wnfsbench; `ipfs` and `clojure` come from PATH. Cryptomator's JVM start is left out, and the
Cryptomator and rs-wnfs programs never ask for a flush to disk. Kubo does not encrypt."""
import filecmp, json, os, random, shutil, statistics, subprocess, sys, time
awaifs, bins, work, runs, out = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), os.path.abspath(sys.argv[3]), int(sys.argv[4]), sys.argv[5]
kopia, here = bins + '/kopia', os.path.dirname(os.path.abspath(__file__))
env = dict(os.environ, RESTIC_PASSWORD='bench', IPFS_PATH=work + '/store', KOPIA_PASSWORD='bench', KOPIA_CHECK_FOR_UPDATES='false', KOPIA_CACHE_DIRECTORY=work + '/cache')
store, to = work + '/store', work + '/restored'
def run(*a): return subprocess.run(a, env=env, check=True, capture_output=True, text=True).stdout
def k(*a): return run(kopia, '--config-file', work + '/kopia.config', '--log-dir', work + '/kopia-log', '--no-use-keychain', *a)
def timed(f):
    start = time.monotonic(); x = f(); return x, round((time.monotonic() - start) * 1000)
def restic(*a): return run(bins + '/restic', '-r', store, '--cache-dir', work + '/cache', *a)
def wnfs(op, d): return run(bins + '/wnfsbench', op, work + '/wnfs.json', store, d)
def crypto(op, d): # its own clock
    text = run('clojure', '-Sdeps', '{:paths [] :deps {org.cryptomator/cryptofs {:mvn/version "2.9.0"} org.slf4j/slf4j-nop {:mvn/version "2.0.16"}}}', '-M', here + '/Cryptofs.clj', op, store, d)
    return round(float(text.split('ms')[-1]))
def size(d): return sum(os.path.getsize(os.path.join(b, f)) for b, _, fs in os.walk(d) for f in fs)
def clear():
    for d in (store, to, work + '/cache', work + '/kopia-log'): shutil.rmtree(d, ignore_errors=True)
r = random.Random(1)
words = [''.join(r.choices('abcdefghijklmnopqrstuvwxyz', k=r.randrange(3, 9))) for _ in range(4000)]
def log(n): return ''.join('2026-12-11T%02d:%02d:%02d.%03dZ %s %s request=%08x path=/api/%s/%d status=%d ms=%d\n' % (r.randrange(24), r.randrange(60), r.randrange(60),
    r.randrange(1000), r.choice(['INFO ', 'INFO ', 'INFO ', 'WARN ', 'ERROR']), r.choice(['auth', 'store', 'web', 'sync']), r.getrandbits(32), r.choice(words[:60]),
    r.randrange(5000), r.choice([200, 200, 200, 204, 304, 404, 500]), r.randrange(900)) for _ in range(n))
kinds = {'words': lambda: ' '.join(r.choices(words, k=720000)), 'log': lambda: log(45000)}
if shutil.disk_usage('/').free < 40e9: sys.exit('stopping: less than 40 GB free') # this needs less than 1 GB
for kind, text in kinds.items():
    os.makedirs(work + '/data/' + kind, exist_ok=True)
    for i in range(16):
        t = text().encode()
        with open(work + '/data/%s/%d' % (kind, i), 'wb') as f: f.write((t * 2)[:4 << 20])
with open(work + '/key', 'wb') as f: f.write(os.urandom(32))
tools = ['awaifs'] + ['kopia ' + c for c in ('none', 'zstd-fastest', 'zstd', 's2-default')] + ['restic', 'cryptomator', 'rs-wnfs', 'kubo']
got = {}
for n in range(runs):
    for kind in kinds:
        src = work + '/data/' + kind
        for tool in (tools if n % 2 == 0 else tools[::-1]):
            clear()
            if tool == 'awaifs':
                _, saved = timed(lambda: run(awaifs, 'save-dir', store, work + '/key', src, '1'))
                _, restored = timed(lambda: run(awaifs, 'restore', store, work + '/key', to))
            elif tool == 'restic':
                restic('init')
                _, saved = timed(lambda: restic('backup', src, '--quiet'))
                _, restored = timed(lambda: restic('restore', 'latest:' + src, '--target', to, '--quiet'))
            elif tool == 'cryptomator': saved, restored = crypto('save', src), crypto('restore', to)
            elif tool == 'rs-wnfs':
                _, saved = timed(lambda: wnfs('save', src)); _, restored = timed(lambda: wnfs('restore', to))
            elif tool == 'kubo':
                run('ipfs', 'init', '--empty-repo')
                id, saved = timed(lambda: run('ipfs', 'add', '-r', '-Q', '--offline', src).split()[-1])
                _, restored = timed(lambda: run('ipfs', 'get', '--offline', '-o', to, id))
            else:
                os.makedirs(store); k('repository', 'create', 'filesystem', '--path', store)
                if tool != 'kopia none': k('policy', 'set', '--global', '--compression=' + tool.split()[1])
                j, saved = timed(lambda: k('snapshot', 'create', src, '--json', '--no-progress')); id = json.loads(j)['rootEntry']['obj']
                _, restored = timed(lambda: k('snapshot', 'restore', id, to, '--no-progress'))
            whole = filecmp.cmpfiles(src, to, os.listdir(src), shallow=False)[1:] == ([], [])
            row = {'run': n, 'data': kind, 'tool': tool, 'save': saved, 'restore': restored, 'bytes': size(store), 'whole': whole, 'load': round(os.getloadavg()[0], 1)}
            with open(out, 'a') as f: f.write(json.dumps(row) + '\n')
            assert whole, row
            got.setdefault((kind, tool), []).append(row)
clear(); shutil.rmtree(work + '/data')
for (kind, tool), rows in got.items():
    print('%-6s %-18s' % (kind, tool), *('%s %d (%d-%d)' % (s, statistics.median(x), min(x), max(x)) for s in ('save', 'restore') for x in [[q[s] for q in rows]]), 'stored %.1f MB' % (rows[-1]['bytes'] / 1e6))
