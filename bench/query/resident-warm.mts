// AWAI-4419: Run AwaiFS resident Ontology SQL and Ayatori Datalog over `awaifs serve` for equivalence and warm benchmarks.
// Usage:
//   node bench/query/resident-warm.mts AWAIFS_BIN SOCKET --check-sql QUERIES.json
//   node bench/query/resident-warm.mts AWAIFS_BIN SOCKET --check-datalog QUERIES.json
//   node bench/query/resident-warm.mts AWAIFS_BIN SOCKET --bench A Z
import fs from "node:fs";
import { ALLOW_ALL, openResidentQuery, type Datom } from "../../osdk/query.mts";

const awaifsBin = process.argv[2]!;
const socketPath = process.argv[3]!;
const mode = process.argv[4]!;
const session = openResidentQuery(awaifsBin, socketPath);

const inList = (l: string[]) => l.map((x) => `'${x.replace(/'/g, "''")}'`).join(",");

async function sqlWalk(start: string, fromCol: string, toCol: string, steps: number): Promise<string[]> {
  const seen = new Set([start]);
  let edge = [start];
  for (let i = 0; i < steps && edge.length; i++) {
    const next: string[] = [];
    for (let k = 0; k < edge.length; k += 500) {
      const res = await session.sqlRaw(`SELECT DISTINCT ${toCol} AS p FROM Link WHERE ${fromCol} IN (${inList(edge.slice(k, k + 500))})`);
      for (const row of res.rows) {
        const p = row[0] as string;
        if (!seen.has(p)) { seen.add(p); next.push(p); }
      }
    }
    edge = next;
  }
  seen.delete(start);
  return [...seen].sort();
}

const HOP3_OUT = `{:find [?p] :in [?s] :where [(hop3 ?s ?p)] :rules [
  [(hop3 ?a ?b) [?l :src ?a] [?l :dst ?b]]
  [(hop3 ?a ?c) [?l1 :src ?a] [?l1 :dst ?b] [?l2 :src ?b] [?l2 :dst ?c]]
  [(hop3 ?a ?d) [?l1 :src ?a] [?l1 :dst ?b] [?l2 :src ?b] [?l2 :dst ?c] [?l3 :src ?c] [?l3 :dst ?d]]
]}`;

const HOP3_IN = `{:find [?p] :in [?s] :where [(hop3 ?s ?p)] :rules [
  [(hop3 ?a ?b) [?l :dst ?a] [?l :src ?b]]
  [(hop3 ?a ?c) [?l1 :dst ?a] [?l1 :src ?b] [?l2 :dst ?b] [?l2 :src ?c]]
  [(hop3 ?a ?d) [?l1 :dst ?a] [?l1 :src ?b] [?l2 :dst ?b] [?l2 :src ?c] [?l3 :dst ?c] [?l3 :src ?d]]
]}`;

const REACH_OUT = `{:find [?dst] :in [?s] :where [(reach ?s ?dst)] :rules [
  [(reach ?a ?b) [?l :src ?a] [?l :dst ?b]]
  [(reach ?a ?c) [?l :src ?a] [?l :dst ?b] (reach ?b ?c)]
]}`;

const REACH_IN = `{:find [?src] :in [?s] :where [(reach-in ?s ?src)] :rules [
  [(reach-in ?a ?b) [?l :dst ?a] [?l :src ?b]]
  [(reach-in ?a ?c) [?l :dst ?a] [?l :src ?b] (reach-in ?b ?c)]
]}`;

try {
  if (mode === "--check-sql") {
    const queries = JSON.parse(fs.readFileSync(process.argv[5]!, "utf8")) as { name: string; sql?: string; walk?: [string, string, string, number] }[];
    const out: Record<string, unknown> = {};
    for (const q of queries) {
      if (q.walk) out[q.name] = await sqlWalk(q.walk[0], q.walk[1], q.walk[2], q.walk[3]);
      else if (q.sql) out[q.name] = (await session.sql(q.sql)).rows;
    }
    console.log(JSON.stringify(out));
  } else if (mode === "--check-datalog") {
    const queries = JSON.parse(fs.readFileSync(process.argv[5]!, "utf8")) as { name: string; query: string; inputs?: unknown[]; hideTag?: string; ordered?: boolean }[];
    const out: Record<string, unknown> = {};
    for (const q of queries) {
      const vis = q.hideTag ? (d: Datom) => d.o !== q.hideTag : ALLOW_ALL;
      const rows = await session.datalog(q.query, vis, q.inputs ?? []);
      out[q.name] = q.ordered ? rows : [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    }
    console.log(JSON.stringify(out));
  } else if (mode === "--bench") {
    const A = process.argv[5]!;
    const Z = process.argv[6]!;
    const sqlQs: Record<string, () => Promise<string[]>> = {
      "one tag": async () => (await session.sqlRaw("SELECT path AS p FROM Tag WHERE tag = 'project=42'")).rows.map((r) => r[0] as string),
      "two tags": async () => (await session.sqlRaw("SELECT t1.path AS p FROM Tag t1 INNER JOIN Tag t2 ON t1.path = t2.path WHERE t1.tag = 'kind=3' AND t2.tag = 'year=2024'")).rows.map((r) => r[0] as string),
      "name": async () => (await session.sqlRaw("SELECT path AS p FROM File WHERE path LIKE '%file-0424%'")).rows.map((r) => r[0] as string),
      "links out, 1 step": async () => (await session.sqlRaw(`SELECT dst AS p FROM Link WHERE src = '${A}'`)).rows.map((r) => r[0] as string),
      "links out, 3 steps": async () => sqlWalk(A, "src", "dst", 3),
      "links out, all": async () => sqlWalk(A, "src", "dst", 1000),
      "links in, 3 steps": async () => sqlWalk(Z, "dst", "src", 3),
      "links in, all": async () => sqlWalk(Z, "dst", "src", 1000),
    };
    const dlQs: Record<string, () => Promise<string[]>> = {
      "one tag": async () => (await session.datalog('{:find [?p] :where [[?t :tag "project=42"] [?t :path ?p]]}', ALLOW_ALL)).map((r) => r[0] as string),
      "two tags": async () => (await session.datalog('{:find [?p] :where [[?t1 :tag "kind=3"] [?t1 :path ?p] [?t2 :tag "year=2024"] [?t2 :path ?p]]}', ALLOW_ALL)).map((r) => r[0] as string),
      "name": async () => (await session.datalog('{:find [?p] :where [[?f :kotobase/coll "File"] [?f :path ?p] [(includes? ?p "file-0424")]]}', ALLOW_ALL)).map((r) => r[0] as string),
      "links out, 1 step": async () => (await session.datalog('{:find [?dst] :in [?s] :where [[?l :src ?s] [?l :dst ?dst]]}', ALLOW_ALL, [A])).map((r) => r[0] as string).filter((p) => p !== A),
      "links out, 3 steps": async () => (await session.datalog(HOP3_OUT, ALLOW_ALL, [A])).map((r) => r[0] as string).filter((p) => p !== A),
      "links out, all": async () => (await session.datalog(REACH_OUT, ALLOW_ALL, [A])).map((r) => r[0] as string).filter((p) => p !== A),
      "links in, 3 steps": async () => (await session.datalog(HOP3_IN, ALLOW_ALL, [Z])).map((r) => r[0] as string).filter((p) => p !== Z),
      "links in, all": async () => (await session.datalog(REACH_IN, ALLOW_ALL, [Z])).map((r) => r[0] as string).filter((p) => p !== Z),
    };

    for (const [engine, qs] of [["awaifs-sql", sqlQs], ["awaifs-datalog", dlQs]] as const) {
      for (const [name, fn] of Object.entries(qs)) {
        const t0 = performance.now();
        const ans = await fn();
        const first = performance.now() - t0;
        const times: number[] = [];
        const end = performance.now() + 4000;
        while (times.length < 200 && performance.now() < end) {
          const s = performance.now();
          await fn();
          times.push(performance.now() - s);
        }
        const half = times.slice(times.length >> 1).sort((a, b) => a - b);
        console.log([engine, name, first.toFixed(4), half[half.length >> 1]!.toFixed(4), [...ans].sort().join(",")].join("\t"));
      }
    }
  } else {
    console.error("Expected --check-sql, --check-datalog, or --bench");
    process.exit(2);
  }
} finally {
  await session.close();
}
