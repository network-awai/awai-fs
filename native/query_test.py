#!/usr/bin/env python3
"""AWAI-4419: Ontology SQL & Ayatori Datalog equivalence + corruption/concurrency/kill tests over the resident index.

  native/query_test.py AWAIFS NEW-DIR [YATAVERSE_DIR] [AYATORI_CP] [SEED]

Tests:
  1. Strict answer equality against Yataverse Ontology SQL and JVM Ayatori on the same saved record (folder & disk).
  2. Strict read-only refusal across CLI `sql`, resident `ask sql`, persistent `session`, and OSDK client.
  3. Corruption (folder packs & disk image), concurrency/conflict (competing writers + concurrent query sessions),
     and kill-mid-write / holder-kill / client-kill interruption tests.
"""
import json, os, random, shutil, signal, socket, subprocess, sys, tempfile, threading, time

B = os.path.abspath(sys.argv[1])
W = os.path.realpath(sys.argv[2])
YATA = os.path.abspath(sys.argv[3]) if len(sys.argv) > 3 and sys.argv[3] else None
AYACP = open(sys.argv[4]).read().strip() if len(sys.argv) > 4 and sys.argv[4] and os.path.isfile(sys.argv[4]) else (sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] else None)
SEED = int(sys.argv[5]) if len(sys.argv) > 5 else 1

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODE = "/opt/homebrew/opt/node@24/bin/node" if os.path.exists("/opt/homebrew/opt/node@24/bin/node") else "node"

os.makedirs(W, exist_ok=True)
SD = tempfile.mkdtemp(prefix="aq")
KEY = W + "/key"
r = random.Random(SEED)
open(KEY, "wb").write(r.randbytes(32))

bad = done = 0
lock = threading.Lock()
def check(what, ok, *more):
    global bad, done
    with lock:
        done += 1
        if not ok:
            bad += 1
            print("BAD", what, *[str(m)[:300] for m in more], flush=True)

def run(*a, **k):
    return subprocess.run([B, *a], capture_output=True, stdin=subprocess.DEVNULL, **k)

def serve(drive, sock):
    p = subprocess.Popen([B, "serve", drive, KEY, sock], stderr=subprocess.DEVNULL)
    for _ in range(200):
        if os.path.exists(sock) and run("ask", sock, "find", "/").returncode == 0:
            return p
        time.sleep(0.05)
    raise SystemExit("serve did not start")

def stop(p, sock):
    check("stop", run("ask", sock, "stop").returncode == 0)
    p.wait(5)
    check("socket removed", not os.path.exists(sock))

def child_pids(p):
    out = subprocess.run(["pgrep", "-P", str(p.pid)], capture_output=True, text=True).stdout.split()
    return [int(x) for x in out]

def edn_str(s):
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t") + '"'

def write_edn_records(path, files, tags, links):
    lines = ["{:files ["]
    for f in files:
        lines.append(f"  {{:path {edn_str(f['path'])} :size {f['size']} :mtime {f['mtime']} :mode {f['mode']}}}")
    lines.append("] :tags [")
    for t in tags:
        lines.append(f"  {{:tagId {edn_str(t['tagId'])} :path {edn_str(t['path'])} :tag {edn_str(t['tag'])}}}")
    lines.append("] :links [")
    for l in links:
        lines.append(f"  {{:linkId {edn_str(l['linkId'])} :src {edn_str(l['src'])} :dst {edn_str(l['dst'])}}}")
    lines.append("]}")
    open(path, "w").write("\n".join(lines))

# ---------------------------------------------------------------------------
# 1. Build a rich synthetic multi-commit dataset (files, tags, links, removals,
#    edits, Unicode, cycles, self-links, dangling links, edge tag "link:").
# ---------------------------------------------------------------------------
def build_dataset(drive, is_disk):
    if is_disk:
        check("format disk", run("format", drive, "64").returncode == 0)
    model_files = {}  # path -> (size, mtime, mode)
    model_tags = {}   # path -> set(tag)

    paths = [
        "d00/file-00001.txt", "d00/file-00002.txt", "d01/file-04240.txt", "d01/FILE-04241.TXT",
        "d02/alpha.txt", "d02/beta.txt", "d02/gamma.txt", "d02/delta.txt", "d02/empty.txt",
        "d03/日本/メモ.txt", "d03/space name.txt", "d04/cycle-a.txt", "d04/cycle-b.txt",
        "d04/cycle-c.txt", "d05/removed.txt", "d05/orphan.txt",
    ]
    for i in range(40):
        paths.append(f"d{10 + (i % 5):02}/gen-{i:03}.txt")

    # Commit 1: add all files, tags, links (including cycle, self-link, dangling link, edge tag "link:")
    ops = []
    for idx, p in enumerate(paths):
        body = b"" if p.endswith("empty.txt") else f"payload-{idx}-{p}\n".encode() * ((idx % 5) + 1)
        fp = f"{W}/src-{idx}"
        open(fp, "wb").write(body)
        mtime = 1765400000000 + idx * 1000
        mode = 493 if idx % 3 == 0 else 420
        ops.append(f"A{p}\0{fp}\0{mtime}\0{mode}\0")
        model_files[p] = (len(body), mtime, mode)
        ts = set()
        ts.add(f"kind={idx % 4}")
        ts.add(f"project={42 if idx % 5 == 0 else idx % 7}")
        ts.add(f"year={2024 if idx % 2 == 0 else 2023}")
        if idx % 6 == 0:
            ts.add("日本語タグ")
        if p == "d02/alpha.txt":
            ts.update(["red", "link:", "linked", "link:d02/beta.txt", "link:d05/nowhere.txt"])
        elif p == "d02/beta.txt":
            ts.update(["link:d02/gamma.txt", "link:d02/beta.txt"])  # self-link + chain
        elif p == "d02/gamma.txt":
            ts.add("link:d02/delta.txt")
        elif p == "d04/cycle-a.txt":
            ts.add("link:d04/cycle-b.txt")
        elif p == "d04/cycle-b.txt":
            ts.add("link:d04/cycle-c.txt")
        elif p == "d04/cycle-c.txt":
            ts.add("link:d04/cycle-a.txt")
        elif p == "d05/removed.txt":
            ts.update(["secret-tag", "link:d02/alpha.txt"])
        elif idx >= 16:
            ts.add(f"link:{paths[idx - 1]}")
            if idx >= 18:
                ts.add(f"link:{paths[idx - 3]}")
        for t in sorted(ts):
            ops.append(f"T{p}\0{t}\0")
        model_tags[p] = ts
    open(W + "/ops1", "w").write("".join(ops))
    p1 = run("save", drive, KEY, W + "/ops1", "100")
    check("commit 1", p1.returncode == 0, p1.stderr)

    # Commit 2: remove d05/removed.txt (its outgoing links/tags vanish), edit d02/alpha.txt, remove a tag, add a link
    fp_edit = W + "/src-edit"
    new_body = b"updated alpha content 1234567890"
    open(fp_edit, "wb").write(new_body)
    ops2 = [
        "Rd05/removed.txt\0",
        f"Ad02/alpha.txt\x00{fp_edit}\x001765409999000\x00493\x00",
        "Ud02/alpha.txt\0red\0",
        "Td02/alpha.txt\0blue\0",
        "Td03/日本/メモ.txt\0link:d02/alpha.txt\0",
    ]
    del model_files["d05/removed.txt"]
    del model_tags["d05/removed.txt"]
    model_files["d02/alpha.txt"] = (len(new_body), 1765409999000, 493)
    model_tags["d02/alpha.txt"].discard("red")
    model_tags["d02/alpha.txt"].add("blue")
    model_tags["d03/日本/メモ.txt"].add("link:d02/alpha.txt")

    open(W + "/ops2", "w").write("".join(ops2))
    p2 = run("save", drive, KEY, W + "/ops2", "200")
    check("commit 2", p2.returncode == 0, p2.stderr)

    files_rec = [{"path": p, "size": v[0], "mtime": v[1], "mode": v[2]} for p, v in sorted(model_files.items())]
    tags_rec = []
    links_rec = []
    for p, ts in sorted(model_tags.items()):
        for t in sorted(ts):
            if t.startswith("link:") and len(t) > 5:
                dst = t[5:]
                links_rec.append({"linkId": f"{p}>{dst}", "src": p, "dst": dst})
            else:
                tags_rec.append({"tagId": f"{t}\t{p}", "path": p, "tag": t})
    tags_rec.sort(key=lambda x: x["tagId"])
    links_rec.sort(key=lambda x: x["linkId"])
    return {"files": files_rec, "tags": tags_rec, "links": links_rec}

SQL_QUERIES = [
    {"name": "all_files", "sql": "SELECT path, size, mtime, mode FROM File ORDER BY path"},
    {"name": "all_tags", "sql": "SELECT tagId, path, tag FROM Tag ORDER BY tagId"},
    {"name": "all_links", "sql": "SELECT linkId, src, dst FROM Link ORDER BY linkId"},
    {"name": "all_filelinks", "sql": "SELECT linkId, src, dst FROM FileLink ORDER BY linkId"},
    {"name": "one_tag", "sql": "SELECT path AS p FROM Tag WHERE tag = 'project=42' ORDER BY path"},
    {"name": "two_tags_join", "sql": "SELECT t1.path AS p FROM Tag t1 INNER JOIN Tag t2 ON t1.path = t2.path WHERE t1.tag = 'kind=3' AND t2.tag = 'year=2024' ORDER BY t1.path"},
    {"name": "two_tags_exists", "sql": "SELECT t1.path AS p FROM Tag t1 WHERE t1.tag = 'kind=0' AND EXISTS (SELECT 1 FROM Tag t2 WHERE t2.tag = 'year=2024' AND t2.path = t1.path) ORDER BY t1.path"},
    {"name": "like_case_sensitive", "sql": "SELECT path AS p FROM File WHERE path LIKE '%file-0424%' ORDER BY path"},
    {"name": "ilike_case_insensitive", "sql": "SELECT path AS p FROM File WHERE path ILIKE '%file-0424%' ORDER BY path"},
    {"name": "unicode_tag", "sql": "SELECT f.path, f.size FROM File f INNER JOIN Tag t ON f.path = t.path WHERE t.tag = '日本語タグ' ORDER BY f.path"},
    {"name": "edge_link_colon_tag", "sql": "SELECT path, tag FROM Tag WHERE tag = 'link:' OR tag = 'linked' ORDER BY tag, path"},
    {"name": "size_range_between", "sql": "SELECT path, size FROM File WHERE size BETWEEN 0 AND 40 ORDER BY size ASC, path ASC"},
    {"name": "left_join_unlinked", "sql": "SELECT f.path FROM File f LEFT JOIN Link l ON f.path = l.src WHERE l.linkId IS NULL ORDER BY f.path"},
    {"name": "group_by_having", "sql": "SELECT tag, COUNT(*) AS n FROM Tag GROUP BY tag HAVING COUNT(*) >= 5 ORDER BY n DESC, tag ASC LIMIT 10"},
    {"name": "agg_file_stats", "sql": "SELECT COUNT(*) AS n, SUM(size) AS total_sz, MIN(size) AS min_sz, MAX(size) AS max_sz FROM File"},
    {"name": "cte_non_recursive", "sql": "WITH p42 AS (SELECT path FROM Tag WHERE tag = 'project=42') SELECT f.path, f.mode FROM File f INNER JOIN p42 ON f.path = p42.path ORDER BY f.path LIMIT 5 OFFSET 2"},
    {"name": "union_paths", "sql": "SELECT src AS p FROM Link WHERE dst = 'd02/alpha.txt' UNION SELECT dst AS p FROM Link WHERE src = 'd02/alpha.txt' ORDER BY p"},
    {"name": "empty_result", "sql": "SELECT path FROM Tag WHERE tag = 'never-exists'"},
    {"name": "walk_out_3", "walk": ["d02/alpha.txt", "src", "dst", 3]},
    {"name": "walk_out_cycle", "walk": ["d04/cycle-a.txt", "src", "dst", 100]},
    {"name": "walk_in_all", "walk": ["d02/delta.txt", "dst", "src", 100]},
]

DATALOG_QUERIES = [
    {"name": "dl_one_tag", "query": '{:find [?p] :where [[?t :tag "project=42"] [?t :path ?p]]}'},
    {"name": "dl_two_tags", "query": '{:find [?p] :where [[?t1 :tag "kind=3"] [?t1 :path ?p] [?t2 :tag "year=2024"] [?t2 :path ?p]]}'},
    {"name": "dl_includes", "query": '{:find [?p] :where [[?f :kotobase/coll "File"] [?f :path ?p] [(includes? ?p "file-0424")]]}'},
    {"name": "dl_starts_with", "query": '{:find [?p] :where [[?f :kotobase/coll "File"] [?f :path ?p] [(starts-with? ?p "d02/")]]}'},
    {"name": "dl_ends_with", "query": '{:find [?p] :where [[?f :kotobase/coll "File"] [?f :path ?p] [(ends-with? ?p ".TXT")]]}'},
    {"name": "dl_numeric_gt", "query": '{:find [?p ?sz] :where [[?f :kotobase/coll "File"] [?f :path ?p] [?f :size ?sz] [(> ?sz 100)]]}'},
    {"name": "dl_3way_join", "query": '{:find [?p ?sz ?dst] :where [[?t :tag "blue"] [?t :path ?p] [?f :kotobase/coll "File"] [?f :path ?p] [?f :size ?sz] [?l :src ?p] [?l :dst ?dst]]}'},
    {"name": "dl_in_param", "query": '{:find [?dst] :in [?s] :where [[?l :src ?s] [?l :dst ?dst]]}', "inputs": ["d02/alpha.txt"]},
    {"name": "dl_reach_out_chain", "query": '{:find [?dst] :in [?s] :where [(reach ?s ?dst)] :rules [[(reach ?a ?b) [?l :src ?a] [?l :dst ?b]] [(reach ?a ?c) [?l :src ?a] [?l :dst ?b] (reach ?b ?c)]]}', "inputs": ["d02/alpha.txt"]},
    {"name": "dl_reach_out_cycle", "query": '{:find [?dst] :in [?s] :where [(reach ?s ?dst)] :rules [[(reach ?a ?b) [?l :src ?a] [?l :dst ?b]] [(reach ?a ?c) [?l :src ?a] [?l :dst ?b] (reach ?b ?c)]]}', "inputs": ["d04/cycle-a.txt"]},
    {"name": "dl_reach_in_all", "query": '{:find [?src] :in [?s] :where [(reach-in ?s ?src)] :rules [[(reach-in ?a ?b) [?l :dst ?a] [?l :src ?b]] [(reach-in ?a ?c) [?l :dst ?a] [?l :src ?b] (reach-in ?b ?c)]]}', "inputs": ["d02/delta.txt"]},
    {"name": "dl_safe_not", "query": '{:find [?p] :where [[?f :kotobase/coll "File"] [?f :path ?p] [(starts-with? ?p "d02/")] (not [?f :mode 493])]}'},
    {"name": "dl_or", "query": '{:find [?p] :where [(or [?t :tag "blue"] [?t :tag "日本語タグ"]) [?t :path ?p]]}'},
    {"name": "dl_agg_count", "query": '{:find [(count ?p)] :where [[?t :tag "project=42"] [?t :path ?p]]}'},
    {"name": "dl_agg_empty", "query": '{:find [(count ?p)] :where [[?t :tag "never-exists"] [?t :path ?p]]}'},
    {"name": "dl_agg_grouped_ordered", "query": '{:find [?tag (count ?p)] :where [[?t :tag ?tag] [?t :path ?p]] :order-by [[(count ?p) :desc] [?tag :asc]] :limit 8}', "ordered": True},
    {"name": "dl_agg_sum_min_max", "query": '{:find [(sum ?sz) (min ?sz) (max ?sz)] :where [[?f :kotobase/coll "File"] [?f :size ?sz]]}'},
    {"name": "dl_custom_visible", "query": '{:find [?p] :where [[?t :tag "blue"] [?t :path ?p]]}', "hideTag": "blue"},
]

def write_ayatori_check_edn(path):
    entries = []
    for q in DATALOG_QUERIES:
        parts = [f":name {edn_str(q['name'])}", f":query {q['query']}"]
        if "inputs" in q:
            parts.append(":inputs [" + " ".join(edn_str(x) for x in q["inputs"]) + "]")
        if "hideTag" in q:
            parts.append(f":hide-tag {edn_str(q['hideTag'])}")
        entries.append("{" + " ".join(parts) + "}")
    open(path, "w").write("[\n" + "\n".join(entries) + "\n]")

def norm_rows(val):
    if isinstance(val, list):
        return [norm_rows(x) for x in val]
    if isinstance(val, dict):
        return {k: norm_rows(v) for k, v in sorted(val.items())}
    return val

# Run equivalence checks on BOTH folder and disk drives!
for kind in ("folder", "disk"):
    drv = f"{W}/eq-{kind}"
    sock = f"{SD}/eq-{kind}.sock"
    recs = build_dataset(drv, kind == "disk")
    rec_json = f"{W}/recs-{kind}.json"
    rec_edn = f"{W}/recs-{kind}.edn"
    sql_q_json = f"{W}/sql-q.json"
    dl_q_json = f"{W}/dl-q.json"
    dl_q_edn = f"{W}/dl-q.edn"
    open(rec_json, "w").write(json.dumps(recs))
    write_edn_records(rec_edn, recs["files"], recs["tags"], recs["links"])
    open(sql_q_json, "w").write(json.dumps(SQL_QUERIES))
    open(dl_q_json, "w").write(json.dumps(DATALOG_QUERIES))
    write_ayatori_check_edn(dl_q_edn)

    # Verify standalone `awaifs sql` matches File/Tag/Link counts too
    rs = run("sql", drv, KEY, "SELECT COUNT(*) AS n FROM File")
    check(f"{kind} standalone sql", rs.returncode == 0 and json.loads(rs.stdout)["rows"] == [[len(recs["files"])]], rs.stdout, rs.stderr)

    p = serve(drv, sock)
    try:
        # AwaiFS Resident SQL
        r_sql = subprocess.run([NODE, f"{REPO}/bench/query/resident-warm.mts", B, sock, "--check-sql", sql_q_json], capture_output=True, text=True)
        check(f"{kind} resident sql ran", r_sql.returncode == 0, r_sql.stderr)
        awai_sql = json.loads(r_sql.stdout) if r_sql.returncode == 0 else {}

        # AwaiFS Resident Datalog
        r_dl = subprocess.run([NODE, f"{REPO}/bench/query/resident-warm.mts", B, sock, "--check-datalog", dl_q_json], capture_output=True, text=True)
        check(f"{kind} resident datalog ran", r_dl.returncode == 0, r_dl.stderr)
        awai_dl = json.loads(r_dl.stdout) if r_dl.returncode == 0 else {}

        # Compare against Yataverse Ontology SQL
        if YATA:
            r_yata = subprocess.run([NODE, f"{REPO}/bench/query/ontology-sql-records.mts", YATA, rec_json, "--check", sql_q_json], capture_output=True, text=True)
            check(f"{kind} yataverse sql ran", r_yata.returncode == 0, r_yata.stderr)
            yata_sql = json.loads(r_yata.stdout) if r_yata.returncode == 0 else {}
            for q in SQL_QUERIES:
                qn = q["name"]
                check(f"{kind} sql == yataverse: {qn}", norm_rows(awai_sql.get(qn)) == norm_rows(yata_sql.get(qn)), awai_sql.get(qn), yata_sql.get(qn))

        # Compare against JVM Ayatori
        if AYACP:
            r_aya = subprocess.run(["java", "-Xmx1g", "-cp", AYACP, "clojure.main", f"{REPO}/bench/query/ayatori-records.clj", rec_edn, "--check", dl_q_edn], capture_output=True, text=True)
            check(f"{kind} ayatori ran", r_aya.returncode == 0, r_aya.stderr)
            aya_dl = json.loads(r_aya.stdout) if r_aya.returncode == 0 else {}
            for q in DATALOG_QUERIES:
                qn = q["name"]
                a_res = awai_dl.get(qn)
                b_res = aya_dl.get(qn)
                if not q.get("ordered") and isinstance(a_res, list) and isinstance(b_res, list):
                    a_res = sorted(a_res, key=lambda x: json.dumps(x))
                    b_res = sorted(b_res, key=lambda x: json.dumps(x))
                check(f"{kind} datalog == ayatori: {qn}", a_res == b_res, a_res, b_res)

        # Read-only refusal checks on native CLI & ask sql
        for bad_sql in (
            "INSERT INTO File VALUES ('x', 1, 1, 420)",
            "UPDATE File SET size = 0",
            "DELETE FROM Tag",
            "DROP TABLE Link",
            "PRAGMA query_only = OFF",
            "SELECT * FROM sqlite_master",
            "SELECT * FROM pragma_table_list",
            "SELECT 1; SELECT 2",
            "ATTACH DATABASE ':memory:' AS z",
        ):
            r1 = run("ask", sock, "sql", bad_sql)
            check(f"{kind} ask sql refused: {bad_sql[:25]}", r1.returncode == 1 and r1.stdout == b"", r1.returncode, r1.stdout, r1.stderr)
            r2 = run("sql", drv, KEY, bad_sql)
            check(f"{kind} cli sql refused: {bad_sql[:25]}", r2.returncode == 1 and r2.stdout == b"", r2.returncode, r2.stdout, r2.stderr)

        # Missing visible? predicate must be refused by OSDK datalog()
        r_vis = subprocess.run([
            NODE, "-e",
            f'import {{ openResidentQuery }} from "{REPO}/osdk/query.mts";'
            f'const s = openResidentQuery({json.dumps(B)}, {json.dumps(sock)});'
            f'try {{ await s.datalog("{{:find [?p] :where [[?t :path ?p]]}}", undefined); process.exit(1); }}'
            f'catch (e) {{ if (!String(e).includes("visibility-predicate-required")) process.exit(2); }}'
            f'finally {{ await s.close(); }}'
        ], capture_output=True, text=True)
        check(f"{kind} datalog refuses missing visible?", r_vis.returncode == 0, r_vis.stderr)
    finally:
        stop(p, sock)

# ---------------------------------------------------------------------------
# 2. Concurrency & Conflict test: 6 concurrent SQL/Datalog readers while 3
#    writers race on saves (creating conflicts) and mutate files/tags/links.
# ---------------------------------------------------------------------------
cdrv = f"{W}/conc"
csock = f"{SD}/conc.sock"
open(f"{W}/c0", "w").write("init")
open(f"{W}/cops0", "w").write(f"Ac/init.txt\0{W}/c0\x00100\x00420\0Tc/init.txt\0seed=1\0")
check("conc init save", run("save", cdrv, KEY, f"{W}/cops0", "1").returncode == 0)
cp = serve(cdrv, csock)
try:
    stop_readers = threading.Event()
    reader_errors = []
    reader_queries = [0]

    def reader_loop(rid):
        sess = subprocess.Popen([B, "ask", csock, "session"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            while not stop_readers.is_set():
                # Every Tag.path and Link.src MUST belong to a committed File.path in the same snapshot (no torn state!)
                q1 = "SELECT COUNT(*) FROM Tag t WHERE NOT EXISTS (SELECT 1 FROM File f WHERE f.path = t.path)"
                q2 = "SELECT COUNT(*) FROM Link l WHERE NOT EXISTS (SELECT 1 FROM File f WHERE f.path = l.src)"
                for q in (q1, q2):
                    sess.stdin.write(q.encode() + b"\0")
                    sess.stdin.flush()
                    line = sess.stdout.readline()
                    if not line:
                        err = sess.stderr.read().decode(errors="replace").strip()
                        reader_errors.append((rid, "unexpected EOF", err))
                        return
                    res = json.loads(line.decode())
                    if not res.get("ok") or res["rows"] != [[0]]:
                        reader_errors.append((rid, q, res))
                        return
                    with lock:
                        reader_queries[0] += 1
        finally:
            try:
                sess.stdin.close()
            except Exception:
                pass
            sess.wait(5)

    rthreads = [threading.Thread(target=reader_loop, args=(i,)) for i in range(6)]
    for t in rthreads:
        t.start()

    conflicts = [0]
    committed = []
    def writer_loop(wid):
        for step in range(12):
            p_name = f"w{wid}/f-{step}.txt"
            fp = f"{W}/w-{wid}-{step}"
            open(fp, "w").write(f"writer {wid} step {step}")
            opfile = f"{W}/wops-{wid}-{step}"
            ops = f"A{p_name}\0{fp}\0{1000 + step}\x00420\0T{p_name}\0w={wid}\0T{p_name}\0link:c/init.txt\0"
            open(opfile, "w").write(ops)
            while True:
                res = run("save", cdrv, KEY, opfile, str(10 + wid * 100 + step))
                if res.returncode == 0:
                    with lock:
                        committed.append(p_name)
                    break
                with lock:
                    conflicts[0] += 1

    wthreads = [threading.Thread(target=writer_loop, args=(i,)) for i in range(3)]
    for t in wthreads:
        t.start()
    for t in wthreads:
        t.join()
    stop_readers.set()
    for t in rthreads:
        t.join()

    check("concurrency: zero torn/failed reader snapshots", len(reader_errors) == 0 and reader_queries[0] > 50, reader_errors[:3], reader_queries[0])
    check("concurrency: all 36 writer commits landed", len(committed) == 36, len(committed), conflicts[0])
    r_fin = run("ask", csock, "sql", "SELECT COUNT(*) FROM File")
    check("concurrency: final File count == 37", r_fin.returncode == 0 and json.loads(r_fin.stdout)["rows"] == [[37]], r_fin.stdout)
    r_lnk = run("ask", csock, "sql", "SELECT COUNT(*) FROM Link WHERE dst = 'c/init.txt'")
    check("concurrency: final Link count == 36", r_lnk.returncode == 0 and json.loads(r_lnk.stdout)["rows"] == [[36]], r_lnk.stdout)

    # -----------------------------------------------------------------------
    # 3. Kill / Interruption tests:
    #    a) SIGKILL holder mid-session -> open session fails closed, serve auto-restarts holder!
    #    b) SIGKILL 20 session clients mid-query -> serve stays healthy, zero leaked children!
    #    c) Malformed / oversized / no-descriptor socket payloads refused!
    # -----------------------------------------------------------------------
    sess = subprocess.Popen([B, "ask", csock, "session"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    sess.stdin.write(b"SELECT COUNT(*) FROM File\0")
    sess.stdin.flush()
    check("session before holder kill", json.loads(sess.stdout.readline().decode())["rows"] == [[37]])

    # Kill the holder (child of serve)
    for cid in child_pids(cp):
        os.kill(cid, signal.SIGKILL)
    time.sleep(0.3)
    sess.stdin.close()
    sess.wait(5)
    # Serve must have restarted holder and still answer accurately
    r_after = run("ask", csock, "sql", "SELECT COUNT(*) FROM File")
    check("serve auto-recovers after holder SIGKILL", r_after.returncode == 0 and json.loads(r_after.stdout)["rows"] == [[37]], r_after.stdout, r_after.stderr)

    # Kill 20 session clients mid-flight
    for _ in range(20):
        q = subprocess.Popen([B, "ask", csock, "session"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        q.stdin.write(b"SELECT path FROM File ORDER BY path\0")
        q.stdin.flush()
        q.stdout.read(8)
        q.kill()
        q.wait()
        q.stdin.close()
        q.stdout.close()
    time.sleep(0.4)
    r_alive = run("ask", csock, "sql", "SELECT COUNT(*) FROM Tag")
    check("serve healthy after 20 killed sessions", r_alive.returncode == 0 and json.loads(r_alive.stdout)["rows"] == [[37]], r_alive.stdout)
    holders = child_pids(cp)
    check("no leaked session processes", len(holders) == 1 and not subprocess.run(["pgrep", "-P", str(holders[0])], capture_output=True).stdout, holders)

    # Oversized query (>32768 bytes) in session returns clean JSON error and keeps session alive
    sess2 = subprocess.Popen([B, "ask", csock, "session"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    sess2.stdin.write(b"SELECT '" + b"a" * 40000 + b"'\0")
    sess2.stdin.flush()
    big_resp = json.loads(sess2.stdout.readline().decode())
    check("oversized query refused cleanly", big_resp.get("ok") is False and "too-large" in big_resp.get("error", ""), big_resp)
    sess2.stdin.write(b"SELECT 42\0")
    sess2.stdin.flush()
    after_big = json.loads(sess2.stdout.readline().decode())
    check("session stays usable after oversized query", after_big.get("ok") is True and after_big["rows"] == [[42]], after_big)
    sess2.stdin.close()
    sess2.wait(5)

    # Raw socket without SCM_RIGHTS descriptors refused for session too
    c = socket.socket(socket.AF_UNIX)
    c.connect(csock)
    try:
        c.sendall(b"session\0")
        c.shutdown(socket.SHUT_WR)
        c.settimeout(3)
        check("session without descriptors refused", c.recv(1) == b"")
    except OSError:
        check("session without descriptors refused", True)
    finally:
        c.close()
finally:
    stop(cp, csock)

# ---------------------------------------------------------------------------
# 4. Kill-Mid-Write test (folder & disk): SIGKILL `save` mid-write 15 times;
#    committed SQL & Datalog state must remain intact and match a valid commit!
# ---------------------------------------------------------------------------
for kind in ("folder", "disk"):
    kdrv = f"{W}/kill-{kind}"
    ksock = f"{SD}/kill-{kind}.sock"
    if kind == "disk":
        check("kill disk format", run("format", kdrv, "64").returncode == 0)
    bigf = f"{W}/bigkill"
    open(bigf, "wb").write(r.randbytes(4 << 20))
    open(f"{W}/kops0", "w").write(f"Ak/base.txt\0{bigf}\x001\x00420\0Tk/base.txt\0base=1\0")
    check(f"kill {kind} base save", run("save", kdrv, KEY, f"{W}/kops0", "1").returncode == 0)
    valid_counts = {1}
    for attempt in range(1, 16):
        open(f"{W}/kops{attempt}", "w").write(f"Ak/f{attempt}.txt\0{bigf}\x00{attempt}\x00420\0Tk/f{attempt}.txt\0k={attempt}\0Tk/f{attempt}.txt\0link:k/base.txt\0")
        sp = subprocess.Popen([B, "save", kdrv, KEY, f"{W}/kops{attempt}", str(attempt + 1)], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        time.sleep(r.uniform(0.001, 0.025))
        sp.kill()
        out_b, _ = sp.communicate()
        if sp.returncode == 0 and out_b:
            valid_counts.add(max(valid_counts) + 1)
    # Verify drive + resident SQL/Datalog after 15 mid-write kills
    kp = serve(kdrv, ksock)
    try:
        r_c = run("ask", ksock, "sql", "SELECT COUNT(*) FROM File")
        r_t = run("ask", ksock, "sql", "SELECT COUNT(*) FROM Tag")
        r_orphan = run("ask", ksock, "sql", "SELECT COUNT(*) FROM Tag t WHERE NOT EXISTS (SELECT 1 FROM File f WHERE f.path = t.path)")
        nfiles = json.loads(r_c.stdout)["rows"][0][0] if r_c.returncode == 0 else -1
        ntags = json.loads(r_t.stdout)["rows"][0][0] if r_t.returncode == 0 else -1
        norph = json.loads(r_orphan.stdout)["rows"][0][0] if r_orphan.returncode == 0 else -1
        check(f"kill-mid-write {kind}: consistent File/Tag state", r_c.returncode == 0 and nfiles >= 1 and nfiles == ntags and norph == 0, nfiles, ntags, norph)
        # And a fresh save after kills still succeeds and is visible!
        open(f"{W}/kops-end", "w").write(f"Ak/after.txt\0{W}/c0\x0099\x00420\0Tk/after.txt\0after=ok\0")
        check(f"kill-mid-write {kind}: save after kills", run("save", kdrv, KEY, f"{W}/kops-end", "999").returncode == 0)
        r_after = run("ask", ksock, "sql", "SELECT path FROM Tag WHERE tag = 'after=ok'")
        check(f"kill-mid-write {kind}: query sees save after kills", r_after.returncode == 0 and json.loads(r_after.stdout)["rows"] == [["k/after.txt"]], r_after.stdout)
    finally:
        stop(kp, ksock)

# ---------------------------------------------------------------------------
# 5. Corruption test (folder packs, head, and disk image):
#    Corrupting saved records must fail closed — NEVER silently return wrong rows!
# ---------------------------------------------------------------------------
# Folder drive corruption
fdrv = f"{W}/eq-folder"
good_files = json.loads(run("sql", fdrv, KEY, "SELECT path, size, mtime, mode FROM File ORDER BY path").stdout)["rows"]
good_tags = json.loads(run("sql", fdrv, KEY, "SELECT tagId, path, tag FROM Tag ORDER BY tagId").stdout)["rows"]
good_links = json.loads(run("sql", fdrv, KEY, "SELECT linkId, src, dst FROM Link ORDER BY linkId").stdout)["rows"]

# Corrupt head file -> must fail closed!
heads = sorted(f for f in os.listdir(fdrv) if f.startswith("head-"))
hpath = f"{fdrv}/{heads[-1]}"
h_orig = open(hpath, "rb").read()
h_bad = bytearray(h_orig)
h_bad[len(h_bad) // 2] ^= 0xFF
open(hpath, "wb").write(h_bad)
check("corrupt head refused by cli sql", run("sql", fdrv, KEY, "SELECT COUNT(*) FROM File").returncode != 0)
check("corrupt head refused by serve", run("serve", fdrv, KEY, f"{SD}/badhead.sock").returncode != 0)
open(hpath, "wb").write(h_orig)

# Corrupt pack bytes across blocks -> every sql query either fails closed OR returns exact uncorrupted rows!
packs = [f"{fdrv}/blocks/{f}" for f in sorted(os.listdir(f"{fdrv}/blocks"))]
corrupt_noticed = 0
for i in range(25):
    pf = r.choice(packs)
    orig = open(pf, "rb").read()
    mod = bytearray(orig)
    mod[r.randrange(len(mod))] ^= 1 << r.randrange(8)
    open(pf, "wb").write(mod)
    r_f = run("sql", fdrv, KEY, "SELECT path, size, mtime, mode FROM File ORDER BY path")
    r_t = run("sql", fdrv, KEY, "SELECT tagId, path, tag FROM Tag ORDER BY tagId")
    r_l = run("sql", fdrv, KEY, "SELECT linkId, src, dst FROM Link ORDER BY linkId")
    if r_f.returncode != 0 or r_t.returncode != 0 or r_l.returncode != 0:
        corrupt_noticed += 1
    check("folder corruption File: fail-closed or exact", r_f.returncode != 0 or json.loads(r_f.stdout)["rows"] == good_files)
    check("folder corruption Tag: fail-closed or exact", r_t.returncode != 0 or json.loads(r_t.stdout)["rows"] == good_tags)
    check("folder corruption Link: fail-closed or exact", r_l.returncode != 0 or json.loads(r_l.stdout)["rows"] == good_links)
    open(pf, "wb").write(orig)
check("folder corruption noticed at least once", corrupt_noticed > 0, corrupt_noticed)

# Disk drive corruption -> fail closed or exact!
ddrv = f"{W}/eq-disk"
d_orig = open(ddrv, "rb").read()
rec_offsets = [o for o in range(32768, len(d_orig), 4096) if d_orig[o:o + 8] == b"AWAIREC1"]
check("disk has AWAIREC1 records", len(rec_offsets) >= 2, len(rec_offsets))
disk_noticed = 0
for o in rec_offsets:
    mod = bytearray(d_orig)
    mod[o + 100] ^= 0xFF
    open(ddrv, "wb").write(mod)
    r_d = run("sql", ddrv, KEY, "SELECT COUNT(*) FROM File")
    if r_d.returncode != 0:
        disk_noticed += 1
    check("disk record corruption fails closed", r_d.returncode != 0 or json.loads(r_d.stdout)["rows"] == [[len(good_files)]])
    open(ddrv, "wb").write(d_orig)
check("disk corruption noticed", disk_noticed == len(rec_offsets), disk_noticed, len(rec_offsets))

shutil.rmtree(W)
shutil.rmtree(SD)
print(f"seed={SEED} {done} checks, {bad} bad")
sys.exit(bad > 0)
