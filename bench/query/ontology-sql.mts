// AWAI-4416: for bench/search.py. Ontology SQL of network-awai/app-itonami-yataverse, on tables in memory.
// Arguments: a checkout of it, the data, then a query to answer once; without one, each is timed: name, first ms, warm ms, answer.
import fs from 'node:fs';
const dir = process.argv[2];
const { executeSql } = await import(dir + '/src/ontology-sql.mts');
// as osdk/sql-object-set-tables.mts makes them
const sqlTableFromObjectRows = (name: string, type: any, rows: any[]) => ({ name, rows, pkColumn: type.primaryKey, pkIndex: new Map(rows.map(r => [String(r[type.primaryKey]), r])),
  columnMap: new Map(Object.keys(type.properties).map(c => [c.toLowerCase(), c])), columnTypes: undefined, tableKind: 'ontology', ontologyKind: 'objectType', palantirDeclaredCols: new Set(Object.keys(type.properties)) });
const files = fs.readFileSync(process.argv[3], 'utf8').trimEnd().split('\n').map(l => { const [path, kind, project, year, ...links] = l.split('\t'); return { path, kind, project, year, links }; });
const cols = (...c: string[]) => Object.fromEntries(c.map(x => [x, { dataType: { type: 'string' } }]));
const file = files.map(({ links, ...f }) => f);
const link = files.flatMap(f => f.links.map(l => ({ id: f.path + '>' + l, src: f.path, dst: l })));
const tables = new Map<string, any>([['file', sqlTableFromObjectRows('file', { primaryKey: 'path', properties: cols('path', 'kind', 'project', 'year') } as any, file)], ['link', sqlTableFromObjectRows('link', { primaryKey: 'id', properties: cols('id', 'src', 'dst') } as any, link)]]);
const snapshot = { basisCid: 'bench', tables };
const A = files[9999].path, Z = files[40].path;
const go = (sql: string) => executeSql(snapshot, sql).rows.map((x: any) => x.p as string);
const inList = (l: string[]) => l.map(x => `'${x}'`).join(',');
function walk(start: string, from: string, to: string, steps: number) { // the caller goes step by step: the language has no recursion
  const seen = new Set([start]); let edge = [start];
  for (let i = 0; i < steps && edge.length; i++) {
    const next: string[] = [];
    for (let k = 0; k < edge.length; k += 500) for (const p of go(`SELECT DISTINCT ${to} AS p FROM link WHERE ${from} IN (${inList(edge.slice(k, k + 500))})`)) if (!seen.has(p)) { seen.add(p); next.push(p); }
    edge = next;
  }
  seen.delete(start); return [...seen];
}
const q: Record<string, () => string[]> = {
  'one tag': () => go("SELECT path AS p FROM file WHERE project = '42'"), 'two tags': () => go("SELECT path AS p FROM file WHERE kind = '3' AND year = '2024'"),
  'name': () => go("SELECT path AS p FROM file WHERE path LIKE '%file-0424%'"), 'links out, 1 step': () => go(`SELECT dst AS p FROM link WHERE src = '${A}'`),
  'links out, 3 steps': () => walk(A, 'src', 'dst', 3), 'links out, all': () => walk(A, 'src', 'dst', 1000), 'links in, 3 steps': () => walk(Z, 'dst', 'src', 3), 'links in, all': () => walk(Z, 'dst', 'src', 1000) };
const only = process.argv[4];
for (const [k, f] of Object.entries(q)) {
  if (only && k !== only) continue;
  const a = performance.now(), x = f(), first = performance.now() - a;
  if (only) { console.log(x.join('\n')); continue; }
  const t: number[] = [], end = performance.now() + 4000;
  while (t.length < 200 && performance.now() < end) { const a = performance.now(); f(); t.push(performance.now() - a); }
  const half = t.slice(t.length >> 1).sort((a, b) => a - b);
  console.log([k, first, half[half.length >> 1], x.sort().join(',')].join('\t'));
}
