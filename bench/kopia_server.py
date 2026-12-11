#!/usr/bin/env python3
"""AWAI-4410: Kopia as a running server, on compare.py's synthetic data.

  bench/kopia_server.py KOPIA WORK RUNS OUT.jsonl

The server listens on 127.0.0.1 with a password made for the run. Asking it and waiting are done from this process,
so they cost Kopia next to nothing. A step ends when the server lists the new snapshot."""
import base64, json, os, secrets, shutil, socket, subprocess, sys, time, urllib.request
kopia, work, runs, out = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
env = dict(os.environ, KOPIA_PASSWORD='bench', KOPIA_CHECK_FOR_UPDATES='false', KOPIA_CACHE_DIRECTORY=work + '/cache')
base = [kopia, '--config-file', work + '/kopia.config', '--log-dir', work + '/kopia-log']
def make(name, files, length):
    root = os.path.join(work, 'data', name)
    if not os.path.isdir(root):
        for i in range(files):
            d = os.path.join(root, 'd%d' % (i % 100)) if files > 1 else root
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, 'f%d' % i), 'wb') as f: f.write(os.urandom(length))
    return root
def quiet():
    if shutil.disk_usage('/').free < 50e9: sys.exit('stopping: less than 50 GB free')
    while os.getloadavg()[0] >= float(os.environ.get('QUIET_LOAD', 8)): time.sleep(5)
os.makedirs(work, exist_ok=True)
for number in range(runs):
    for label, src in ([] if os.environ.get('SMALL_ONLY') else [('one 256 MiB file', make('big', 1, 268435456))]) + [('10,000 files of 4 KiB', make('small', 10000, 4096))]:
        for d in ('store', 'cache', 'kopia-log'): shutil.rmtree(os.path.join(work, d), ignore_errors=True)
        os.makedirs(work + '/store')
        subprocess.run([*base, 'repository', 'create', 'filesystem', '--path', work + '/store'], env=env, check=True, capture_output=True)
        with socket.socket() as s: s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]
        password = secrets.token_hex(16); url = 'http://127.0.0.1:%d' % port
        server = subprocess.Popen([*base, 'server', 'start', '--insecure', '--address', url, '--server-username', 'bench', '--disable-csrf-token-checks'],
                                  env=dict(env, KOPIA_SERVER_PASSWORD=password), stdout=subprocess.DEVNULL, stderr=open(work + '/server.log', 'w'))
        def api(path, body=None):
            request = urllib.request.Request(url + path, None if body is None else json.dumps(body).encode(),
                {'Authorization': 'Basic ' + base64.b64encode(('bench:' + password).encode()).decode(), 'Content-Type': 'application/json'})
            return json.loads(urllib.request.urlopen(request, timeout=30).read())
        try:
            for _ in range(200):
                try: api('/api/v1/sources'); break
                except OSError: time.sleep(.1)
            def newest():
                found = [s for s in api('/api/v1/sources')['sources'] if s['source']['path'] == src]
                return found and found[0]['status'] == 'IDLE' and (found[0].get('lastSnapshot') or {}).get('startTime')
            def save():
                before = newest()
                api('/api/v1/sources', {'path': src, 'createSnapshot': True, 'policy': {}})
                while newest() in (False, None, [], before): time.sleep(.002)
            def whole(): # every file is in it
                last = [s for s in api('/api/v1/sources')['sources'] if s['source']['path'] == src][0]['lastSnapshot']
                summary = last['rootEntry']['summ']
                return not last.get('incomplete') and summary['files'] == sum(len(fs) for _, _, fs in os.walk(src)) and not summary.get('numFailed')
            def step(what):
                for b, _, fs in os.walk(src):
                    for f in fs:
                        with open(os.path.join(b, f), 'rb') as h: h.read()
                quiet(); load = os.getloadavg()[0]; start = time.monotonic(); save()
                row = {'run': number + 1, 'tool': 'kopia-server', 'data': label, 'step': what, 'load1': round(load, 1), 'ms': round((time.monotonic() - start) * 1000)}
                if not whole(): row.update(ms='unknown', why='snapshot is not whole')
                print(row, flush=True)
                with open(out, 'a') as f: f.write(json.dumps(row) + '\n')
            step('save'); step('save again, unchanged')
            if label.startswith('10,000'):
                with open(src + '/d7/f507', 'wb') as f: f.write(os.urandom(4096))
                step('find and save one changed file')
        finally: server.kill(); server.wait()
