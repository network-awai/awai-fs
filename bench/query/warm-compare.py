#!/usr/bin/env python3
"""AWAI-4419: Warm performance comparison of AwaiFS resident Ontology SQL & Ayatori Datalog
against Yataverse Ontology SQL and JVM Ayatori on the same 10,000-file synthetic dataset.

  bench/query/warm-compare.py AWAIFS NEW-DIR RUNS OUT.jsonl YATAVERSE_DIR AYATORI_CP

Dataset matches bench/search.py (AWAI-4416): 10,000 files, 30,000 tags, 29,970 links (seed 7),
queried over the normalized File / Tag / Link ontology defined in osdk/ontology.mts.
Every query answer is checked for strict equality against the independent model.
"""
import json, os, random, shutil, statistics, subprocess, sys, tempfile, time

B = os.path.abspath(sys.argv[1])
W = os.path.realpath(sys.argv[2])
RUNS = int(sys.argv[3])
OUT = os.path.abspath(sys.argv[4])
YATA = os.path.abspath(sys.argv[5])
CP_RAW = open(sys.argv[6]).read().strip() if os.path.isfile(sys.argv[6]) else sys.argv[6]
CP = ":".join(os.path.abspath(x) for x in CP_RAW.split(":"))

Q = os.path.dirname(os.path.abspath(__file__))
NODE = "/opt/homebrew/opt/node@24/bin/node" if os.path.exists("/opt/homebrew/opt/node@24/bin/node") else "node"

if os.path.exists(W):
    shutil.rmtree(W)
os.makedirs(W + "/files")
SD = tempfile.mkdtemp(prefix="awq")

N, r = 10000, random.Random(7)
names = [f"d{i % 100:02}/file-{i:05}.txt" for i in range(N)]
tags = [[f"kind={r.randrange(10)}", f"project={r.randrange(100)}", f"year={r.randrange(2021, 2026)}"] for _ in names]
links = [sorted({r.randrange(i) for _ in range(3)}) if i else [] for i in range(N)]
sizes = []
for i, n in enumerate(names):
    p = f"{W}/files/{n}"
    os.makedirs(os.path.dirname(p), exist_ok=True)
    body = f"{i} {r.random()}\n"
    open(p, "w").write(body)
    sizes.append(len(body.encode()))
KEY = W + "/key"
open(KEY, "wb").write(r.randbytes(32))

# Reference model answers (identical to bench/search.py)
back = [[] for _ in names]
for i, ls in enumerate(links):
    for j in ls:
        back[j].append(i)

def reach(start, steps, edges):
    seen, edge = {start}, [start]
    for _ in range(steps):
        edge = [j for i in edge for j in edges[i] if j not in seen and not seen.add(j)]
    return sorted(names[i] for i in seen - {start})

A_IDX, Z_IDX = 9999, 40
A, Z = names[A_IDX], names[Z_IDX]
BY = {
    "one tag": sorted(n for n, t in zip(names, tags) if "project=42" in t),
    "two tags": sorted(n for n, t in zip(names, tags) if "kind=3" in t and "year=2024" in t),
    "name": sorted(n for n in names if "file-0424" in n),
    "links out, 1 step": reach(A_IDX, 1, links),
    "links out, 3 steps": reach(A_IDX, 3, links),
    "links out, all": reach(A_IDX, 1000, links),
    "links in, 3 steps": reach(Z_IDX, 3, back),
    "links in, all": reach(Z_IDX, 1000, back),
}
print("Expected answer sizes:", {k: len(v) for k, v in BY.items()}, flush=True)

def run(*cmd):
    return subprocess.run(cmd, check=True, capture_output=True).stdout.decode()

# Save into encrypted folder & disk drives
ops = "".join(
    f"T{n}\0{t}\0"
    for n, ls, ts in zip(names, links, tags)
    for t in ts + ["link:" + names[j] for j in ls]
)
open(W + "/ops", "w").write(ops)

drives = {}
for kind in ("folder", "disk"):
    d = f"{W}/{kind}"
    if kind == "disk":
        run(B, "format", d, "100")
    run(B, "save-dir", d, KEY, W + "/files", "1")
    run(B, "save", d, KEY, W + "/ops", "2")
    drives[kind] = d

# Export exact saved File / Tag / Link records from AwaiFS for Yataverse & Ayatori
list_lines = run(B, "list", drives["folder"], KEY).splitlines()
file_recs = []
for line in list_lines:
    sz, mt, md, path = line.split(" ", 3)
    file_recs.append({"path": path, "size": int(sz), "mtime": int(mt), "mode": int(md)})
tag_recs = [{"tagId": f"{t}\t{n}", "path": n, "tag": t} for n, ts in zip(names, tags) for t in ts]
link_recs = [{"linkId": f"{n}>{names[j]}", "src": n, "dst": names[j]} for n, ls in zip(names, links) for j in ls]

rec_json = W + "/records.json"
open(rec_json, "w").write(json.dumps({"files": file_recs, "tags": tag_recs, "links": link_recs}))

def edn_str(s):
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"').replace("\t", "\\t") + '"'

rec_edn = W + "/records.edn"
with open(rec_edn, "w") as f:
    f.write("{:files [\n")
    for x in file_recs:
        f.write(f" {{:path {edn_str(x['path'])} :size {x['size']} :mtime {x['mtime']} :mode {x['mode']}}}\n")
    f.write("] :tags [\n")
    for x in tag_recs:
        f.write(f" {{:tagId {edn_str(x['tagId'])} :path {edn_str(x['path'])} :tag {edn_str(x['tag'])}}}\n")
    f.write("] :links [\n")
    for x in link_recs:
        f.write(f" {{:linkId {edn_str(x['linkId'])} :src {edn_str(x['src'])} :dst {edn_str(x['dst'])}}}\n")
    f.write("]}\n")

def start_serve(drive, sock):
    p = subprocess.Popen([B, "serve", drive, KEY, sock], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(200):
        if os.path.exists(sock) and subprocess.run([B, "ask", sock, "find", "no such"], capture_output=True).returncode == 0:
            return p
        time.sleep(0.02)
    raise SystemExit("serve did not start")

def stop_serve(p, sock):
    subprocess.run([B, "ask", sock, "stop"], check=True, capture_output=True)
    p.wait(5)

rows = []
def note(tool, what, first_ms, warm_ms, right):
    row = {
        "tool": tool,
        "what": what,
        "first_ms": round(first_ms, 4),
        "warm_ms": round(warm_ms, 4),
        "right": right,
        "load": round(os.getloadavg()[0], 2),
    }
    rows.append(row)
    with open(OUT, "a") as f:
        f.write(json.dumps(row) + "\n")

ps = {}
socks = {}
for kind in ("folder", "disk"):
    socks[kind] = f"{SD}/{kind}.sock"
    ps[kind] = start_serve(drives[kind], socks[kind])

try:
    tools_order = ["awaifs-folder", "awaifs-disk", "yataverse-sql", "ayatori"]
    for r_idx in range(RUNS):
        order = tools_order if r_idx % 2 == 0 else tools_order[::-1]
        for entry in order:
            if entry in ("awaifs-folder", "awaifs-disk"):
                kind = entry.split("-")[1]
                out = run(NODE, f"{Q}/resident-warm.mts", B, socks[kind], "--bench", A, Z)
                for line in out.splitlines():
                    eng, qname, first, warm, ans = line.split("\t")
                    got = ans.split(",") if ans else []
                    tool_name = f"{eng}-{kind}"
                    note(tool_name, qname, float(first), float(warm), got == BY[qname])
            elif entry == "yataverse-sql":
                out = run(NODE, f"{Q}/ontology-sql-records.mts", YATA, rec_json, "--bench", A, Z)
                for line in out.splitlines():
                    qname, first, warm, ans = line.split("\t")
                    got = ans.split(",") if ans else []
                    note("yataverse-sql", qname, float(first), float(warm), got == BY[qname])
            elif entry == "ayatori":
                out = run("java", "-Xmx2g", "-cp", CP, "clojure.main", f"{Q}/ayatori-records.clj", rec_edn, "--bench", A, Z)
                for line in out.splitlines():
                    qname, first, warm, ans = line.split("\t")
                    got = ans.split(",") if ans else []
                    note("ayatori", qname, float(first), float(warm), got == BY[qname])
finally:
    for kind in ("folder", "disk"):
        stop_serve(ps[kind], socks[kind])
    shutil.rmtree(W, ignore_errors=True)
    shutil.rmtree(SD, ignore_errors=True)

all_tools = ["awaifs-sql-disk", "awaifs-sql-folder", "awaifs-datalog-disk", "awaifs-datalog-folder", "yataverse-sql", "ayatori"]
print("\nWarm median ms (File/Tag/Link schema, 10,000 files, 30,000 tags, 29,970 links):")
header = "| query | " + " | ".join(all_tools) + " |"
print(header)
print("| --- | " + " | ".join(["---:"] * len(all_tools)) + " |")
any_wrong = False
for qname in BY:
    cells = []
    for t in all_tools:
        xs = [x for x in rows if x["tool"] == t and x["what"] == qname]
        ok = all(x["right"] for x in xs)
        if not ok:
            any_wrong = True
        med = statistics.median(x["warm_ms"] for x in xs)
        cells.append(f"{med:.3f}" + ("" if ok else " WRONG"))
    print(f"| {qname} | " + " | ".join(cells) + " |")

if any_wrong:
    sys.exit("ONE OR MORE ANSWERS WERE WRONG")
