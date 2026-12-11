#!/usr/bin/env python3
"""AWAI-4416: adding metadata, and searching by name, by tag and along links. 10,000 made-up files.

  bench/search.py AWAIFS RESTIC NEW-DIR RUNS OUT.jsonl AYATORI-CLASSPATH YATAVERSE [OLDER-AWAIFS]

Every file has three tags (30,000 in all) and, but for the first, up to three links to earlier files. Each time is one process from start to exit,
the files being in the page cache; `attributes` alone is this Python program, which counts against it. Answers are compared with the right ones.
Encrypted: awaifs, restic. What each stands for: awaifs-folder a folder of packs, awaifs-disk one formatted file; sqlite a database
file with indexes, made and searched by the sqlite3 program; attributes one attribute on each file; ayatori and ontology-sql
(Yataverse's) read the data from a text file and make their indexes in memory; kubo DAG-CBOR nodes put in with `ipfs dag import`, no daemon running.

Then the same, warm: inside one process that has everything in memory. There is nothing of that kind in the native awaifs."""
import ctypes, fcntl, hashlib, json, os, plistlib, random, re, shutil, statistics, struct, subprocess, sys, time

B, RESTIC, W, runs, out = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), os.path.realpath(sys.argv[3]), int(sys.argv[4]), os.path.abspath(sys.argv[5])
CP, YATA = open(sys.argv[6]).read().strip() if os.path.isfile(sys.argv[6]) else sys.argv[6], os.path.abspath(sys.argv[7])
CP, Q = ':'.join(os.path.abspath(x) for x in CP.split(':')), os.path.dirname(os.path.abspath(__file__)) + '/query/'
OLD = os.path.abspath(sys.argv[8]) if len(sys.argv) > 8 else None
N, r = 10000, random.Random(7)
os.makedirs(W + '/files')
names = [f'd{i % 100:02}/file-{i:05}.txt' for i in range(N)]
tags = [[f'kind={r.randrange(10)}', f'project={r.randrange(100)}', f'year={r.randrange(2021, 2026)}'] for _ in names]
links = [sorted({r.randrange(i) for _ in range(3)}) if i else [] for i in range(N)]
for i, n in enumerate(names):
    os.makedirs(os.path.dirname(f'{W}/files/{n}'), exist_ok=True); open(f'{W}/files/{n}', 'w').write(f'{i} {r.random()}\n')
KEY = W + '/key'; open(KEY, 'wb').write(r.randbytes(32))
env = dict(os.environ, IPFS_PATH=W + '/ipfs', RESTIC_PASSWORD='bench', RESTIC_CACHE_DIR=W + '/cache', RESTIC_REPOSITORY=W + '/restic')


def run(*a, stdin=None): return subprocess.run(a, check=True, capture_output=True, input=stdin, env=env).stdout.decode()
def flush(path): f = os.open(path, os.O_RDONLY); fcntl.fcntl(f, 51); os.close(f)
rows = []
def note(tool, what, ms, right, **more):
    row = {'tool': tool, 'what': what, 'ms': round(ms, 1), 'right': right, 'load': round(os.getloadavg()[0], 1), **more}; rows.append(row); open(out, 'a').write(json.dumps(row) + '\n')
def once(tool, what, f, want=None):
    s = time.perf_counter(); x = f(); ms = (time.perf_counter() - s) * 1000; note(tool, what, ms, want is None or x == want); return x

# The right answers.
back = [[] for _ in names]
for i, l in enumerate(links):
    for j in l: back[j].append(i)
def reach(start, steps, edges):
    seen, edge = {start}, [start]
    for _ in range(steps):
        edge = [j for i in edge for j in edges[i] if j not in seen and not seen.add(j)]
    return sorted(names[i] for i in seen - {start})
A, Z = 9999, 40
BY = {'one tag': sorted(n for n, t in zip(names, tags) if 'project=42' in t), 'two tags': sorted(n for n, t in zip(names, tags) if 'kind=3' in t and 'year=2024' in t),
      'name': sorted(n for n in names if 'file-0424' in n), 'links out, 1 step': reach(A, 1, links), 'links out, 3 steps': reach(A, 3, links), 'links out, all': reach(A, 1000, links),
      'links in, 3 steps': reach(Z, 3, back), 'links in, all': reach(Z, 1000, back)}
STEPS = {'links out, 1 step': (A, 'out', 1), 'links out, 3 steps': (A, 'out', 3), 'links out, all': (A, 'out', 1000), 'links in, 3 steps': (Z, 'in', 3), 'links in, all': (Z, 'in', 1000)}
print({k: len(v) for k, v in BY.items()})
lines = lambda t: sorted(t.splitlines())
tools = {}

# awaifs
ops = ''.join(f'T{n}\0{t}\0' for n, l, x in zip(names, links, tags) for t in x + ['link:' + names[j] for j in l])
open(W + '/ops', 'w').write(ops); open(W + '/op1', 'w').write(f'T{names[5]}\0one=more\0')
def awai(B, d):
    return {**{q: (lambda t: lambda: lines(run(B, 'search', d, KEY, '10000', '', '', *t)))(t) for q, t in (('one tag', ['project=42']), ('two tags', ['kind=3', 'year=2024']))},
            'name': (lambda: sorted(l.split(' ', 3)[3] for l in run(B, 'list', d, KEY).splitlines() if 'file-0424' in l)) if B == OLD else lambda: lines(run(B, 'find', d, KEY, 'file-0424')),
            **({} if B == OLD else {q: (lambda x: lambda: sorted(l.split(' ', 1)[1] for l in run(B, 'links', d, KEY, names[x[0]], x[1], str(x[2])).splitlines()))(x) for q, x in STEPS.items()})}
for tool in ('awaifs-folder', 'awaifs-disk'):
    d = W + '/' + tool
    if 'disk' in tool: run(B, 'format', d, '100')
    run(B, 'save-dir', d, KEY, W + '/files', '1')
    once(tool, 'add all', lambda: run(B, 'save', d, KEY, W + '/ops', '2') and None)
    for k in range(runs): open(W + '/op1', 'w').write(f'T{names[5]}\0one={k}\0'); once(tool, 'add one', lambda: run(B, 'save', d, KEY, W + '/op1', str(3 + k)) and None)
    tools[tool] = awai(B, d)
if OLD: tools['awaifs-before'] = awai(OLD, W + '/awaifs-folder')

# sqlite
db = W + '/db'
q = lambda s: s.replace("'", "''")
sql = 'PRAGMA fullfsync=1; BEGIN; CREATE TABLE tags(tag TEXT, path TEXT, PRIMARY KEY(tag, path)) WITHOUT ROWID; CREATE TABLE links(a TEXT, b TEXT, PRIMARY KEY(a, b)) WITHOUT ROWID; CREATE INDEX back ON links(b, a); CREATE TABLE files(path TEXT PRIMARY KEY);\n'
sql += ''.join(f"INSERT INTO files VALUES('{n}');\n" + ''.join(f"INSERT INTO tags VALUES('{t}','{n}');" for t in x) + ''.join(f"INSERT INTO links VALUES('{n}','{names[j]}');" for j in l) + '\n' for n, x, l in zip(names, tags, links)) + 'COMMIT;'
once('sqlite', 'add all', lambda: run('sqlite3', db, stdin=sql.encode()) and None)
for k in range(runs): once('sqlite', 'add one', lambda: run('sqlite3', db, f"PRAGMA fullfsync=1; INSERT INTO tags VALUES('one={k}','{names[5]}')") and None)
walk = lambda x: f"WITH RECURSIVE f(p, s) AS (SELECT '{names[x[0]]}', 0 UNION SELECT {'b' if x[1] == 'out' else 'a'}, s + 1 FROM f JOIN links ON {'a' if x[1] == 'out' else 'b'} = p WHERE s < {x[2]}) SELECT DISTINCT p FROM f WHERE s > 0"
everything = lambda x: f"WITH RECURSIVE f(p) AS (SELECT '{names[x[0]]}' UNION SELECT {'b' if x[1] == 'out' else 'a'} FROM f JOIN links ON {'a' if x[1] == 'out' else 'b'} = p) SELECT p FROM f WHERE p <> '{names[x[0]]}'"
SQLS = {'one tag': "SELECT path FROM tags WHERE tag='project=42'", 'two tags': "SELECT path FROM tags t WHERE tag='kind=3' AND EXISTS(SELECT 1 FROM tags x WHERE x.tag='year=2024' AND x.path=t.path)",
    'name': "SELECT path FROM files WHERE path LIKE '%file-0424%'", **{k: everything(x) if x[2] == 1000 else walk(x) for k, x in STEPS.items()}}
tools['sqlite'] = {k: (lambda s: lambda: lines(run('sqlite3', db, s)))(s) for k, s in SQLS.items()}

# attributes of files
libc = ctypes.CDLL(None, use_errno=True); UT = b'com.apple.metadata:_kMDItemUserTags'; room = ctypes.create_string_buffer(65536)
def put(i):
    v = plistlib.dumps(tags[i] + ['link:' + names[j] for j in links[i]], fmt=plistlib.FMT_BINARY)
    if libc.setxattr(f'{W}/files/{names[i]}'.encode(), UT, v, ctypes.c_size_t(len(v)), 0, 0): sys.exit('setxattr')
def get(i):
    k = libc.getxattr(f'{W}/files/{names[i]}'.encode(), UT, room, ctypes.c_size_t(65536), 0, 0); return plistlib.loads(room.raw[:k])
def add_all():
    for i in range(N): put(i)
    flush(W + '/files')
once('attributes', 'add all', add_all)
for _ in range(runs): once('attributes', 'add one', lambda: (put(5), flush(f'{W}/files/{names[5]}')) and None)
where = {n: i for i, n in enumerate(names)}
tools['attributes'] = {'one tag': lambda: sorted(n for i, n in enumerate(names) if 'project=42' in get(i)), 'two tags': lambda: sorted(n for i, n in enumerate(names) if {'kind=3', 'year=2024'} <= set(get(i)))}
def attr_walk(x):
    if x[1] == 'out': e = lambda i: [where[t[5:]] for t in get(i) if t.startswith('link:')]
    else:
        b = {}
        for i in range(N):
            for t in get(i):
                if t.startswith('link:'): b.setdefault(where[t[5:]], []).append(i)
        e = lambda i: b.get(i, [])
    class E:
        def __getitem__(self, i): return e(i)
    return reach(x[0], x[2], E())
tools['attributes'].update({k: (lambda x: lambda: attr_walk(x))(x) for k, x in STEPS.items()})
cut = lambda t: sorted(os.path.relpath(l, W + '/files') for l in t.splitlines())
tools['find'] = {'name': lambda: cut(run('find', W + '/files', '-type', 'f', '-name', '*file-0424*'))}
tools['fd'] = {'name': lambda: cut(run('fd', '-I', '-H', 'file-0424', W + '/files'))}

# Programs with everything in memory
open(W + '/data', 'w').write(''.join('\t'.join([n, *(t.split('=')[1] for t in x), *(names[j] for j in l)]) + '\n' for n, x, l in zip(names, tags, links)))
AYA, SQL = ['java', '-Xmx1g', '-cp', CP, 'clojure.main', Q + 'ayatori.clj', W + '/data'], ['node', Q + 'ontology-sql.mts', YATA, W + '/data']
for tool, c in (('ayatori', AYA), ('ontology-sql', SQL)): tools[tool] = {k: (lambda c, k: lambda: lines(run(*c, k)))(c, k) for k in BY}

# Kubo: DAG-CBOR
def head(m, n): return bytes([m << 5 | n]) if n < 24 else bytes([m << 5 | 24, n]) if n < 256 else bytes([m << 5 | 25]) + struct.pack('>H', n)
def text(s): return head(3, len(s.encode())) + s.encode()
def link(c): return b'\xd8\x2a' + head(2, len(c) + 1) + b'\0' + c
def cid(b): return b'\x01\x71\x12\x20' + hashlib.sha256(b).digest()
def b32(c): import base64; return 'b' + base64.b32encode(c).decode().lower().rstrip('=')
def varint(n):
    x = b''
    while n > 127: x += bytes([n & 127 | 128]); n >>= 7
    return x + bytes([n])
cids, car = [], []
def add_block(b): c = cid(b); car.append(varint(len(c) + len(b)) + c + b); return c
for i in range(N): cids.append(add_block(head(5, 3) + text('path') + text(names[i]) + text('tags') + head(4, 3) + b''.join(map(text, tags[i])) + text('links') + head(4, len(links[i])) + b''.join(link(cids[j]) for j in links[i])))
top = add_block(head(4, N) + b''.join(map(link, cids)))
h = head(5, 2) + text('roots') + head(4, 1) + link(top) + text('version') + head(0, 1)
open(W + '/car', 'wb').write(varint(len(h)) + h + b''.join(car))
run('ipfs', 'init', '--empty-repo'); once('kubo', 'add all', lambda: run('ipfs', 'dag', 'import', '--offline', W + '/car') and None)
for k in range(runs):
    node = json.dumps({'path': names[5], 'tags': tags[5] + [f'one={k}'], 'links': [{'/': b32(cids[j])} for j in links[5]]})
    once('kubo', 'add one', lambda: run('ipfs', 'dag', 'put', '--offline', '--store-codec=dag-cbor', '--input-codec=dag-json', stdin=node.encode()) and None) # only the node: what leads to it would change too
folder = run('ipfs', 'add', '-r', '-Q', '--offline', W + '/files').split()[-1]
of = {b32(c): n for c, n in zip(cids, names)}
tools['kubo'] = {'name': lambda: sorted(f'd{int(l[5:10]) % 100:02}/{l}' for l in run('ipfs', 'refs', '-r', '--offline', '--format=<linkname>', folder).splitlines() if 'file-0424' in l),
                 **{k: (lambda x: lambda: sorted(of[l] for l in run('ipfs', 'refs', '-r', '--unique', '--offline', f'--max-depth={x[2]}', b32(cids[x[0]])).split()))(x) for k, x in STEPS.items() if x[1] == 'out'}}

# restic
run(RESTIC, 'init'); run(RESTIC, 'backup', '-q', W + '/files')
tools['restic'] = {'name': lambda: sorted(l[len(W) + 7:] for l in run(RESTIC, 'find', '*file-0424*').splitlines() if l.startswith(W))}

for n in range(runs):
    for tool in (list(tools) if n % 2 == 0 else list(tools)[::-1]):
        for what, f in tools[tool].items(): once(tool, what, f, BY[what])
whats = ['add all', 'add one', *BY]
for what in whats:
    print(what, f'({len(BY[what])})' if what in BY else '')
    for tool in dict.fromkeys(q['tool'] for q in rows):
        x = [q for q in rows if q['tool'] == tool and q['what'] == what]
        if x: print(f"   {tool:15}{statistics.median(q['ms'] for q in x):9.1f}  ({min(q['ms'] for q in x)}-{max(q['ms'] for q in x)})", '' if all(q['right'] for q in x) else 'WRONG')
print('\nwarm, in one process: first, then warm')
import sqlite3
con = sqlite3.connect(db)
def in_process(k):
    t = []; x = None
    for _ in range(100):
        a = time.perf_counter(); x = [z[0] for z in con.execute(SQLS[k])]; t.append((time.perf_counter() - a) * 1000)
        if sum(t) > 4000: break
    return f'{k}\t{t[0]}\t{statistics.median(t[len(t) // 2:])}\t' + ','.join(sorted(x))
for n in range(runs):
    for tool, text in (('ayatori', run(*AYA)), ('ontology-sql', run(*SQL)), ('sqlite', '\n'.join(in_process(k) for k in BY))):
        for l in text.splitlines():
            k, first, warm, x = l.split('\t'); note(tool, 'warm: ' + k, 0, x.split(',') == BY[k], first=round(float(first), 3), warm=round(float(warm), 3))
for k in BY:
    print(f'{k:20}', *(f"{tool} {statistics.median(q['warm'] for q in x):.3f} {'' if all(q['right'] for q in x) else 'WRONG'} |" for tool in ('ayatori', 'ontology-sql', 'sqlite') for x in [[q for q in rows if q['tool'] == tool and q['what'] == 'warm: ' + k]]))
con.close(); shutil.rmtree(W)
