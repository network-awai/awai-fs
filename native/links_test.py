#!/usr/bin/env python3
"""AWAI-4416: `find` and `links`, with made-up data in a new directory.   native/links_test.py AWAIFS NEW-DIR [SEED]

Adds and removes links, other tags and files at random, and after each save compares what the program says with a model."""
import os, random, shutil, subprocess, sys
B, W = os.path.abspath(sys.argv[1]), os.path.realpath(sys.argv[2]); r = random.Random(int((sys.argv + ['1'])[3]))
os.mkdir(W); open(W + '/key', 'wb').write(r.randbytes(32)); open(W + '/x', 'w').write('x')
P = [f'{r.choice(["d", "日本", "e f"])}/{r.choice("abcあ😀")}{i}.txt' for i in range(60)]
files, tags, bad, done = set(), {}, 0, 0
def run(*a): return subprocess.run([B, a[0], W + '/d', W + '/key', *a[1:]], capture_output=True)
def check(ok, *what):
    global bad, done
    done += 1
    if not ok: bad += 1; print('BAD', *what)
for n in range(1, 41):
    ops, removed = [], set(r.sample(sorted(files), min(len(files), r.randrange(4)))) if n % 3 == 0 else set()
    for p in removed: ops.append(f'R{p}\0'); files.discard(p); tags.pop(p, None)
    for p in r.sample(sorted(set(P) - removed), 8): ops.append(f'A{p}\0{W}/x\0{n}\x00420\0'); files.add(p)
    for p in r.sample(sorted(files), min(len(files), 20)):
        t = r.choice(['link:' + r.choice(P), 'link:' + p, 'link:', 'linked', 'a=b', 'link:nowhere'])
        if t in tags.get(p, ()) and r.random() < .7: ops.append(f'U{p}\0{t}\0'); tags[p].discard(t)
        else: ops.append(f'T{p}\0{t}\0'); tags.setdefault(p, set()).add(t)
    open(W + '/ops', 'w').write(''.join(ops)); p = run('save', W + '/ops', str(n)); check(p.returncode == 0, 'save', p.stderr)
    out = {p: {t[5:] for t in ts if t.startswith('link:') and len(t) > 5} for p, ts in tags.items()}; into = {}
    for a, bs in out.items():
        for b in bs: into.setdefault(b, set()).add(a)
    for _ in range(6):
        start, way, steps = r.choice(P + ['nowhere']), r.choice(['out', 'in', 'both']), r.choice([1, 2, 5, 1000])
        seen, edge, want = {start}, [start], []
        for k in range(1, steps + 1):
            edge = sorted({q for p in edge for q in (out.get(p, set()) if way != 'in' else set()) | (into.get(p, set()) if way != 'out' else set())} - seen, key=lambda p: p.encode())
            seen |= set(edge); want += [f'{k} {p}' for p in edge]
            if not edge: break
        p = run('links', start, way, str(steps)); check(p.returncode == 0 and p.stdout.decode().splitlines() == want, 'links', start, way, steps, p.stderr, p.stdout.decode().splitlines(), want)
    for text in ('1', 'あ', 'd/', 'nothing like it'):
        p = run('find', text); check(p.returncode == 0 and sorted(p.stdout.decode().splitlines()) == sorted(f for f in files if text in f), 'find', text, p.stderr)
    p = run('search', '10000', '', '', 'a=b', '--', 'linked'); check(p.returncode == 0 and p.stdout.decode().splitlines() == sorted((f for f, t in tags.items() if 'a=b' in t and 'linked' not in t), key=lambda p: p.encode()), 'search')
for a in (['links', 'a', 'up', '1'], ['links', 'a', 'out', '0'], ['links', 'a', 'out', '1001'], ['links', '../a', 'out', '1'], ['links', 'a', 'out'], ['find'], ['find', '']): check(run(*a).returncode == 1, *a)
shutil.rmtree(W); print(done, 'checks,', bad, 'bad'); sys.exit(bad > 0)
