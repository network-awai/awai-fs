#!/usr/bin/env python3
"""AWAI-4418: questions to a resident AwaiFS, against programs that read the files.   bench/resident.py AWAIFS NEW-DIR RUNS OUT.jsonl

10,000 made-up text files of about 3.9 kB in 100 directories, each with 3 tags and up to 3 links. The other programs read them
from APFS, with the files in the page cache; git has them in one commit. Times are of a whole process, from start to exit, in
milliseconds, in a random order. Every answer is compared with the right one. Only awaifs encrypts."""
import json, os, random, shutil, statistics, subprocess, sys, tempfile, time
B, W, runs, OUT = os.path.abspath(sys.argv[1]), os.path.realpath(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
if shutil.disk_usage(os.path.dirname(W)).free < 45e9: sys.exit('too little free space')
N, r = 10000, random.Random(7); SRC = W + '/s'; os.makedirs(SRC); KEY = W + '/key'; open(KEY, 'wb').write(r.randbytes(32)); SD = tempfile.mkdtemp()
words = [''.join(r.choices('abcdefghijklmnopqrstuvwxyz', k=r.randrange(3, 9))) for _ in range(4000)]
names = [f'd{i % 100:02}/file-{i:05}.txt' for i in range(N)]; body, tags, links = {}, {}, {}
for i, n in enumerate(names):
    body[n] = '\n'.join(' '.join(r.choices(words, k=10)) for _ in range(60)) + ('\nneedle_xyzzy here\n' if i % 1000 == 5 else '\n')
    tags[n] = [f'kind={r.randrange(10)}', f'project={r.randrange(100)}', f'year={r.randrange(2021, 2026)}']; links[n] = sorted({names[r.randrange(i)] for _ in range(3)}) if i else []
    os.makedirs(os.path.dirname(f'{SRC}/{n}'), exist_ok=True); open(f'{SRC}/{n}', 'w').write(body[n])
word = words[0]; has = lambda w: sorted(n for n in names if w in body[n])
def env(**k): return {**os.environ, 'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_AUTHOR_NAME': 't', 'GIT_AUTHOR_EMAIL': 't@example.invalid', 'GIT_COMMITTER_NAME': 't', 'GIT_COMMITTER_EMAIL': 't@example.invalid', **k}
def run(*c, cwd=SRC):
    p = subprocess.run(c, capture_output=True, stdin=subprocess.DEVNULL, cwd=cwd, env=env())
    if p.returncode not in (0, 1): raise SystemExit((c, p.returncode, p.stderr[-300:]))
    return p.stdout.decode()
rows = []
def note(tool, what, t, **k): rows.append({'tool': tool, 'what': what, 'ms': round(t * 1000, 3), **k}); open(OUT, 'a').write(json.dumps(rows[-1]) + '\n')
run('git', 'init', '-q'); run('git', 'add', '.'); run('git', 'commit', '-qm', 'x')
open(W + '/ops', 'w').write(''.join(f'T{n}\0{t}\0' for n in names for t in tags[n] + ['link:' + l for l in links[n]]))

for kind in ('folder', 'disk'):
    d = f'{W}/{kind}'
    if kind == 'disk': run(B, 'format', d, '256')
    run('mv', SRC + '/.git', W + '/git'); run(B, 'save-dir', d, KEY, SRC, '1'); run('mv', W + '/git', SRC + '/.git'); run(B, 'save', d, KEY, W + '/ops', '2')
    def start():
        s = f'{SD}/{kind}'; a = time.perf_counter(); p = subprocess.Popen([B, 'serve', d, KEY, s], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        while subprocess.run([B, 'ask', s, 'find', 'no such'], capture_output=True).returncode: time.sleep(.002)
        return p, s, time.perf_counter() - a
    for _ in range(runs):
        p, s, t = start(); note(kind, 'start', t, right=True)
        if _ < runs - 1: run(B, 'ask', s, 'stop'); p.wait()
    if kind == 'folder':
        kids = run('pgrep', '-P', str(p.pid)).split(); print('resident megabytes:', sum(int(run('ps', '-o', 'rss=', '-p', k)) for k in [str(p.pid), *kids]) / 1024)
    A = [B, 'ask', s]; ls = lambda t: sorted(x.removeprefix('./') for x in t.splitlines())
    want = {'find 10': sorted(n for n in names if 'file-0424' in n), 'grep 10': has('needle_xyzzy'), 'grep none': [], f'grep {len(has(word))}': has(word), 'grep 2 letters': has('qz')}
    texts = dict(zip(want, ('file-0424', 'needle_xyzzy', 'needle_absent', word, 'qz')))
    jobs = []
    for k, w in want.items():
        T = texts[k]
        if k[:4] == 'find': o = {'find': ['find', '.', '-path', './.git', '-prune', '-o', '-type', 'f', '-path', f'*{T}*', '-print'], 'fd': ['fd', '-F', T], 'git ls-files': ['git', 'ls-files', f'*{T}*'], 'awaifs': A + ['find', T]}
        else: o = {'grep -r': ['grep', '-rlF', '--exclude-dir=.git', T, '.'], 'ripgrep': ['rg', '-lF', T, '.'], 'git grep': ['git', 'grep', '-lF', T], 'awaifs': A + ['grep', 'names', T]}
        jobs += [(t if t != 'awaifs' else kind, k, c, w) for t, c in o.items() if t == 'awaifs' or kind == 'folder']
    by = {'1 tag': (['search', '10000', '', '', 'project=42'], sorted(n for n in names if 'project=42' in tags[n])), '2 tags': (['search', '10000', '', '', 'kind=3', 'year=2024'], sorted(n for n in names if {'kind=3', 'year=2024'} <= set(tags[n])))}
    def walk(s, f, k):
        seen, edge = {s}, {s}
        while edge and k: edge = {q for p in edge for q in f.get(p, ())} - seen; seen |= edge; k -= 1
        return sorted(seen - {s})
    into = {}
    for n in names:
        for l in links[n]: into.setdefault(l, []).append(n)
    for k, st, f, way, m in (('links out, 3 steps', names[-1], links, 'out', 3), ('links out, all', names[-1], links, 'out', 1000), ('links in, 3 steps', names[40], into, 'in', 3), ('links in, all', names[40], into, 'in', 1000)): by[k] = (['links', st, way, str(m)], walk(st, f, m))
    for k, (c, w) in by.items(): jobs.append((kind, k, A + c, w))
    jobs.append((kind, 'list', A + ['list'], names)); 
    if kind == 'folder': jobs.append(('git status', 'nothing changed', ['git', 'status', '--short'], []))
    for _ in range(runs + 1):
        random.shuffle(jobs)
        for t, k, c, w in jobs:
            a = time.perf_counter(); o = run(*c); e = time.perf_counter() - a
            got = ls(o)
            if 'links' in c: got = sorted(x.split(' ', 1)[1] for x in o.splitlines())
            if c[-1:] == ['list']: got = sorted(x.split(' ', 3)[3] for x in o.splitlines())
            if _: note(t, k, e, right=got == sorted(w))
    for i in range(runs): # a file is saved, and then looked for
        f = f'{W}/new'; open(f, 'w').write(f'fresh_{i}'); open(W + '/o', 'w').write(f'Ad00/new{i}\0{f}\x001\x00420\0')
        a = time.perf_counter(); run(B, 'save', d, KEY, W + '/o', '9'); b = time.perf_counter(); o = run(*A, 'grep', 'names', f'fresh_{i}'); c = time.perf_counter()
        note(kind, 'save one file', b - a, right=True); note(kind, 'the first question after it', c - b, right=o == f'd00/new{i}\n')
    run(*A, 'stop'); p.wait()
for k in dict.fromkeys(q['what'] for q in rows):
    print(f'{k:28}', *(f"{t} {statistics.median(q['ms'] for q in x):.1f}{'' if all(q['right'] for q in x) else ' WRONG'} |" for t in dict.fromkeys(q['tool'] for q in rows) if (x := [q for q in rows if q['tool'] == t and q['what'] == k])))
shutil.rmtree(W); shutil.rmtree(SD)
