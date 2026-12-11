#!/usr/bin/env python3
"""AWAI-4402 (F6): how much showing a drive in Finder slows `git status` and a build.

  bench/finder_overhead.py PROJECT DRIVE APP FOLDER OUT.jsonl [PAIRS]

PROJECT is a git project with 10,000 files data/d<i%100>/f<i>; DRIVE is the one being served, APP the registered
AwaiFSFinder program, FOLDER where Finder shows it. Each pair has one turn with Finder and one without, in random
order. Both change 20 files and then time 10 `git status` and one build. With Finder, data/ is meanwhile saved to
DRIVE, Finder refreshed and the 20 files read there; the turn ends once that has finished, so none of it reaches
the next. Each turn waits up to 5 minutes for the load to fall below 12. The test domain stays registered."""
import json, os, random, statistics as st, subprocess, sys, threading, time
project, drive, app, folder, out = [os.path.abspath(p) for p in sys.argv[1:6]]
pairs = int(sys.argv[6]) if len(sys.argv) > 6 else 40
quiet = dict(stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)

def change():
    changed = {'d%d/f%d' % (i % 100, i): os.urandom(4096) for i in random.sample(range(10000), 20)}
    for name, data in changed.items():
        with open(os.path.join(project, 'data', name), 'wb') as f: f.write(data)
    return changed
def show(changed, result):
    try:
        start, left = time.monotonic(), dict(changed)
        subprocess.run(['node', '.agent-output/compiled/graph.cjs', 'save-dir', drive, os.path.join(project, 'data')], **quiet)
        subprocess.run([app, 'refresh'], **quiet)
        while left: # until Finder has every one of them
            for name in list(left):
                try:
                    with open(os.path.join(folder, name), 'rb') as f:
                        if f.read() == left[name]: del left[name]
                except OSError: pass
            if left:
                if time.monotonic() - start > 300: raise Exception('not in Finder after 300 s: %s' % sorted(left)[:3])
                time.sleep(.2)
        result['seconds'] = time.monotonic() - start
    except Exception as e: result['error'] = e
def timed(command):
    start = time.monotonic(); subprocess.run(command, cwd=project, **quiet); return round(time.monotonic() - start, 4)
def turn(finder):
    for _ in range(60):
        if os.getloadavg()[0] < 12: break
        time.sleep(5)
    load, result, worker = os.getloadavg()[0], {}, None
    changed = change()
    if finder: worker = threading.Thread(target=show, args=(changed, result)); worker.start()
    git = []
    for _ in range(10): git.append(timed(['git', 'status'])); time.sleep(.2)
    build = timed(['node', 'bench/compile.mts'])
    if worker:
        worker.join()
        if 'error' in result: sys.exit('failed: %s' % result['error'])
    return {'finder': finder, 'git status': round(st.median(git), 4), 'build': build, 'load1': round(load, 1),
            'in Finder after': round(result['seconds'], 1) if finder else None}

turn(True); turn(False) # not counted
rows = []
for number in range(1, pairs + 1):
    for finder in random.sample([False, True], 2):
        rows.append({'pair': number, **turn(finder)})
        with open(out, 'a' if len(rows) > 1 else 'w') as f: f.write(json.dumps(rows[-1]) + '\n')
by = {(r['pair'], r['finder']): r for r in rows}
for what in ('git status', 'build'):
    ratios = [(by[n, True][what] / by[n, False][what] - 1) * 100 for n in range(1, pairs + 1)]
    again = sorted(st.median(random.choices(ratios, k=pairs)) for _ in range(4000))
    print('%s: off %.3f s, on %.3f s, median of pairs %+.1f%% (95%%: %+.1f to %+.1f)' % (what,
        *(st.median(r[what] for r in rows if r['finder'] == v) for v in (False, True)), st.median(ratios), again[100], again[3899]))
late = [r['in Finder after'] for r in rows if r['finder']]
print('seconds until all 20 were in Finder: median %.1f, most %.1f' % (st.median(late), max(late)))
