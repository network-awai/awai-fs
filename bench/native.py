#!/usr/bin/env python3
"""AWAI-4403: the native program and the compiled .cljc one, saving and reading one file, in turn.

  bench/native.py <native program> <compiled graph.cjs> <work directory> <runs> <out.jsonl>

Times the native program's whole process, from start to exit. The .cljc one reports its own time, without starting Node,
as for F4. Waits for the load to fall below QUIET_LOAD (default 8), and stops everything below 50 GB free."""
import hashlib, json, os, shutil, subprocess, sys, time
program, graph, work, runs, out = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), os.path.abspath(sys.argv[3]), int(sys.argv[4]), sys.argv[5]
SIZE = 256 * 1024 * 1024
def quiet():
    if shutil.disk_usage('/').free < 50e9: sys.exit('stopping: less than 50 GB free')
    while os.getloadavg()[0] >= float(os.environ.get('QUIET_LOAD', 8)): time.sleep(5)
def record(**r):
    with open(out, 'a') as f: f.write(json.dumps(r) + '\n')
def do(tool, step, run, argv):
    quiet(); load = round(os.getloadavg()[0], 1); t = time.monotonic()
    r = subprocess.run(argv, capture_output=True, text=True, env=dict(os.environ, AWAI_THREADS='6'))
    ms = (time.monotonic() - t) * 1000
    if r.returncode: sys.exit(f'{tool} {step}: {r.stderr}')
    if tool == 'cljc': ms = json.loads(r.stdout.splitlines()[-1])['ms']
    record(run=run, tool=tool, step=step, mibPerSecond=round(SIZE / 1048576 / ms * 1000, 1), ms=round(ms, 1), load1=load)
    return r.stdout
os.makedirs(work)
src, key, ops, d = (os.path.join(work, n) for n in ('big.bin', 'key', 'ops', 'drive'))
digest = hashlib.sha256()
with open(src, 'wb') as f:
    for _ in range(64):
        b = os.urandom(SIZE // 64); f.write(b); digest.update(b)
with open(key, 'wb') as f: f.write(os.urandom(32))
with open(ops, 'wb') as f: f.write(b'Abig.bin\0' + src.encode() + b'\0' + b'0\0' + b'420\0')
for run in range(1, runs + 1):
    for tool in ('native', 'cljc') if run % 2 else ('cljc', 'native'):
        shutil.rmtree(d, ignore_errors=True)
        do(tool, 'seal', run, [program, 'save', d, key, ops, '0'] if tool == 'native' else ['node', graph, 'seal', d, 'file', src])
        got = do(tool, 'read', run, [program, 'hash', d, key, 'big.bin'] if tool == 'native' else ['node', graph, 'read', d])
        if digest.hexdigest() not in got: sys.exit('wrong bytes')
shutil.rmtree(work)
