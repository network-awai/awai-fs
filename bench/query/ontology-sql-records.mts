// AWAI-4419: Run Yataverse Ontology SQL over saved File, Tag, Link records for equivalence and warm benchmarks.
// Usage:
//   node bench/query/ontology-sql-records.mts YATAVERSE_DIR RECORDS.json --check QUERIES.json
//   node bench/query/ontology-sql-records.mts YATAVERSE_DIR RECORDS.json --bench A Z
import fs from "node:fs";
import path from "node:path";

const yataDir = process.argv[2]!;
const recordsPath = process.argv[3]!;
const mode = process.argv[4]!;
const { executeSql } = await import(path.resolve(yataDir, "src/ontology-sql.mts"));

const sqlTableFromObjectRows = (name: string, pk: string, cols: readonly string[], rows: Record<string, unknown>[]) => ({
  name,
  rows,
  pkColumn: pk,
  pkIndex: new Map(rows.map((r) => [String(r[pk]), r])),
  columnMap: new Map(cols.map((c) => [c.toLowerCase(), c])),
  columnTypes: undefined,
  tableKind: "ontology",
  ontologyKind: "objectType",
  palantirDeclaredCols: new Set(cols),
});

interface RecordsFile {
  files: { path: string; size: number; mtime: number; mode: number }[];
  tags: { tagId: string; path: string; tag: string }[];
  links: { linkId: string; src: string; dst: string }[];
}

const data = JSON.parse(fs.readFileSync(recordsPath, "utf8")) as RecordsFile;
const fileTable = sqlTableFromObjectRows("File", "path", ["path", "size", "mtime", "mode"], data.files);
const tagTable = sqlTableFromObjectRows("Tag", "tagId", ["tagId", "path", "tag"], data.tags);
const linkTable = sqlTableFromObjectRows("Link", "linkId", ["linkId", "src", "dst"], data.links);
const fileLinkTable = sqlTableFromObjectRows("FileLink", "linkId", ["linkId", "src", "dst"], data.links);

const tables = new Map<string, unknown>([
  ["file", fileTable],
  ["tag", tagTable],
  ["link", linkTable],
  ["filelink", fileLinkTable],
]);
const snapshot = { basisCid: "awai-4419", tables };

const go = (sql: string) => executeSql(snapshot, sql).rows as Record<string, unknown>[];
const inList = (l: string[]) => l.map((x) => `'${x.replace(/'/g, "''")}'`).join(",");

function walk(start: string, fromCol: string, toCol: string, steps: number): string[] {
  const seen = new Set([start]);
  let edge = [start];
  for (let i = 0; i < steps && edge.length; i++) {
    const next: string[] = [];
    for (let k = 0; k < edge.length; k += 500) {
      const rows = go(`SELECT DISTINCT ${toCol} AS p FROM Link WHERE ${fromCol} IN (${inList(edge.slice(k, k + 500))})`);
      for (const r of rows) {
        const p = r.p as string;
        if (!seen.has(p)) { seen.add(p); next.push(p); }
      }
    }
    edge = next;
  }
  seen.delete(start);
  return [...seen].sort();
}

if (mode === "--check") {
  const queries = JSON.parse(fs.readFileSync(process.argv[5]!, "utf8")) as { name: string; sql?: string; walk?: [string, string, string, number] }[];
  const out: Record<string, unknown> = {};
  for (const q of queries) {
    if (q.walk) {
      out[q.name] = walk(q.walk[0], q.walk[1], q.walk[2], q.walk[3]);
    } else if (q.sql) {
      out[q.name] = go(q.sql);
    }
  }
  console.log(JSON.stringify(out));
} else if (mode === "--bench") {
  const A = process.argv[5]!;
  const Z = process.argv[6]!;
  const qs: Record<string, () => string[]> = {
    "one tag": () => go("SELECT path AS p FROM Tag WHERE tag = 'project=42'").map((r) => r.p as string),
    "two tags": () => go("SELECT t1.path AS p FROM Tag t1 INNER JOIN Tag t2 ON t1.path = t2.path WHERE t1.tag = 'kind=3' AND t2.tag = 'year=2024'").map((r) => r.p as string),
    "name": () => go("SELECT path AS p FROM File WHERE path LIKE '%file-0424%'").map((r) => r.p as string),
    "links out, 1 step": () => go(`SELECT dst AS p FROM Link WHERE src = '${A}'`).map((r) => r.p as string),
    "links out, 3 steps": () => walk(A, "src", "dst", 3),
    "links out, all": () => walk(A, "src", "dst", 1000),
    "links in, 3 steps": () => walk(Z, "dst", "src", 3),
    "links in, all": () => walk(Z, "dst", "src", 1000),
  };
  for (const [k, f] of Object.entries(qs)) {
    const t0 = performance.now();
    const ans = f();
    const first = performance.now() - t0;
    const times: number[] = [];
    const end = performance.now() + 4000;
    while (times.length < 200 && performance.now() < end) {
      const s = performance.now();
      f();
      times.push(performance.now() - s);
    }
    const half = times.slice(times.length >> 1).sort((a, b) => a - b);
    console.log([k, first.toFixed(4), half[half.length >> 1]!.toFixed(4), [...ans].sort().join(",")].join("\t"));
  }
} else {
  console.error("Expected --check or --bench");
  process.exit(2);
}
