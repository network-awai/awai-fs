// AWAI-4419: Read-only Ontology SQL and Ayatori Datalog over the resident AwaiFS index (`awaifs serve`).
// Both query languages read `File`, `Tag`, and `Link` (defined in `osdk/ontology.mts`) from the same saved record.
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export type SqlValue = string | number | null;

export interface SqlResult {
  readonly columns: readonly string[];
  readonly rows: readonly Record<string, SqlValue>[];
  readonly rowCount: number;
}

export interface SqlRawResult {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly SqlValue[])[];
}

export interface SqlLimits {
  readonly maxQueryBytes?: number;
  readonly maxResultRows?: number;
}

export const DEFAULT_SQL_LIMITS = Object.freeze({
  maxQueryBytes: 32 * 1024,
  maxResultRows: 10_000,
});

export interface OntologyTableSchema {
  readonly apiName: string;
  readonly sqlName: string;
  readonly primaryKey: string;
  readonly columns: readonly string[];
}

// Mirrors File, Tag, and FileLink (displayName "Link") in osdk/ontology.mts.
export const RESIDENT_ONTOLOGY_TABLES: Readonly<Record<string, OntologyTableSchema>> = Object.freeze({
  file: { apiName: "File", sqlName: "file", primaryKey: "path", columns: ["path", "size", "mtime", "mode"] },
  tag: { apiName: "Tag", sqlName: "tag", primaryKey: "tagId", columns: ["tagId", "path", "tag"] },
  link: { apiName: "FileLink", sqlName: "link", primaryKey: "linkId", columns: ["linkId", "src", "dst"] },
  filelink: { apiName: "FileLink", sqlName: "link", primaryKey: "linkId", columns: ["linkId", "src", "dst"] },
});

export interface Datom {
  readonly s: string;
  readonly p: string;
  readonly o: string | number;
}

export type VisibilityPredicate = (datom: Datom) => boolean;

/** Explicit opt-in visibility predicate allowing all materialized datoms (ADR-2607050500). */
export const ALLOW_ALL: VisibilityPredicate = () => true;

// ---------------------------------------------------------------------------
// Read-only Ontology SQL validation & normalization (matching Yataverse SQL)
// ---------------------------------------------------------------------------

const FORBIDDEN_SQL_WORDS = new Set([
  "INSERT", "UPDATE", "DELETE", "DROP", "ALTER", "CREATE", "TRUNCATE",
  "MERGE", "GRANT", "REVOKE", "PRAGMA", "ATTACH", "DETACH", "VACUUM",
  "REINDEX", "BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT", "RELEASE",
  "EXPLAIN", "LOAD_EXTENSION", "EXEC", "EXECUTE", "COPY", "CALL", "SET",
  "RECURSIVE",
]);

interface SqlToken {
  readonly kind: "word" | "string" | "ident" | "symbol" | "number";
  readonly text: string;
  readonly raw: string;
  readonly start: number;
  readonly end: number;
}

function tokenizeSql(sql: string): SqlToken[] {
  const out: SqlToken[] = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i]!;
    if (ch === "\0") throw new Error("SQL_NUL_REFUSED");
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") { i++; continue; }
    if (ch === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < n && sql[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      if (end < 0) throw new Error("SQL_UNTERMINATED_COMMENT");
      i = end + 2;
      continue;
    }
    if (ch === "'") {
      const start = i++;
      while (i < n) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      if (sql[i - 1] !== "'" || i === start + 1) throw new Error("SQL_UNTERMINATED_STRING");
      out.push({ kind: "string", text: sql.slice(start + 1, i - 1).replace(/''/g, "'"), raw: sql.slice(start, i), start, end: i });
      continue;
    }
    if (ch === '"' || ch === "`") {
      const q = ch;
      const start = i++;
      let body = "";
      let closed = false;
      while (i < n) {
        if (sql[i] === q) {
          if (sql[i + 1] === q) { body += q; i += 2; continue; }
          i++;
          closed = true;
          break;
        }
        body += sql[i++];
      }
      if (!closed) throw new Error("SQL_UNTERMINATED_IDENTIFIER");
      out.push({ kind: "ident", text: body, raw: `"${body.replace(/"/g, '""')}"`, start, end: i });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i++;
      while (i < n && /[A-Za-z0-9_]/.test(sql[i]!)) i++;
      const word = sql.slice(start, i);
      out.push({ kind: "word", text: word, raw: word, start, end: i });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i++;
      while (i < n && /[0-9.]/.test(sql[i]!)) i++;
      const num = sql.slice(start, i);
      out.push({ kind: "number", text: num, raw: num, start, end: i });
      continue;
    }
    const two = sql.slice(i, i + 2);
    if (two === "<>" || two === "!=" || two === "<=" || two === ">=" || two === "||") {
      out.push({ kind: "symbol", text: two, raw: two, start: i, end: i + 2 });
      i += 2;
      continue;
    }
    out.push({ kind: "symbol", text: ch, raw: ch, start: i, end: i + 1 });
    i++;
  }
  return out;
}

function isForbiddenIdent(name: string): boolean {
  const up = name.toUpperCase();
  return FORBIDDEN_SQL_WORDS.has(up) || up.startsWith("SQLITE_") || up.startsWith("PRAGMA_");
}

function exprTokenSpanEnd(tokens: readonly SqlToken[], idx: number): number {
  let i = idx;
  if (i >= tokens.length) return i;
  const t = tokens[i]!;
  if (t.kind === "symbol" && t.text === "(") {
    let depth = 1;
    i++;
    while (i < tokens.length && depth > 0) {
      if (tokens[i]!.kind === "symbol" && tokens[i]!.text === "(") depth++;
      else if (tokens[i]!.kind === "symbol" && tokens[i]!.text === ")") depth--;
      i++;
    }
    return i;
  }
  i++;
  while (i < tokens.length) {
    const cur = tokens[i]!;
    if (cur.kind === "symbol" && cur.text === "." && i + 1 < tokens.length) { i += 2; continue; }
    if (cur.kind === "symbol" && cur.text === "(") {
      let depth = 1;
      i++;
      while (i < tokens.length && depth > 0) {
        if (tokens[i]!.kind === "symbol" && tokens[i]!.text === "(") depth++;
        else if (tokens[i]!.kind === "symbol" && tokens[i]!.text === ")") depth--;
        i++;
      }
      continue;
    }
    break;
  }
  return i;
}

function exprTokenSpanStart(tokens: readonly SqlToken[], idx: number): number {
  let i = idx - 1;
  if (i < 0) return idx;
  const t = tokens[i]!;
  if (t.kind === "symbol" && t.text === ")") {
    let depth = 1;
    i--;
    while (i >= 0 && depth > 0) {
      if (tokens[i]!.kind === "symbol" && tokens[i]!.text === ")") depth++;
      else if (tokens[i]!.kind === "symbol" && tokens[i]!.text === "(") depth--;
      i--;
    }
    if (i >= 0 && (tokens[i]!.kind === "word" || tokens[i]!.kind === "ident")) i--;
    return i + 1;
  }
  while (i > 0 && tokens[i - 1]!.kind === "symbol" && tokens[i - 1]!.text === ".") i -= 2;
  return i;
}

export function validateAndRewriteOntologySql(sql: string, limits?: SqlLimits): { readonly sql: string; readonly maxResultRows: number } {
  const maxBytes = Math.min(limits?.maxQueryBytes ?? DEFAULT_SQL_LIMITS.maxQueryBytes, DEFAULT_SQL_LIMITS.maxQueryBytes);
  const maxResultRows = Math.min(limits?.maxResultRows ?? DEFAULT_SQL_LIMITS.maxResultRows, DEFAULT_SQL_LIMITS.maxResultRows);
  if (typeof sql !== "string" || sql.trim().length === 0) throw new Error("SQL_EMPTY");
  if (Buffer.byteLength(sql, "utf8") > maxBytes) throw new Error("SQL_QUERY_TOO_LARGE");

  const tokens = tokenizeSql(sql);
  if (tokens.length === 0) throw new Error("SQL_EMPTY");

  // Optional single trailing semicolon; refuse stacked statements.
  const endIdx = tokens[tokens.length - 1]!.kind === "symbol" && tokens[tokens.length - 1]!.text === ";"
    ? tokens.length - 1
    : tokens.length;
  for (let i = 0; i < endIdx; i++) {
    if (tokens[i]!.kind === "symbol" && tokens[i]!.text === ";") throw new Error("SQL_MULTIPLE_STATEMENTS");
  }
  const active = tokens.slice(0, endIdx);
  if (active.length === 0) throw new Error("SQL_EMPTY");

  const first = active[0]!;
  if (first.kind !== "word" || (first.text.toUpperCase() !== "SELECT" && first.text.toUpperCase() !== "WITH")) {
    throw new Error("SQL_READ_ONLY_REFUSED");
  }

  // Collect CTE names declared by non-recursive WITH ... AS (...)
  const cteNames = new Set<string>();
  let depth = 0;
  let maxDepth = 0;
  for (let i = 0; i < active.length; i++) {
    const t = active[i]!;
    if (t.kind === "symbol" && t.text === "(") { depth++; if (depth > maxDepth) maxDepth = depth; }
    else if (t.kind === "symbol" && t.text === ")") { depth--; }
    if (maxDepth > 64) throw new Error("SQL_NESTING_TOO_DEEP");
    if (t.kind === "word" || t.kind === "ident") {
      if (isForbiddenIdent(t.text)) throw new Error(`SQL_FORBIDDEN_KEYWORD: ${t.text}`);
    }
    if (depth === 0 && (t.kind === "word" || t.kind === "ident") && i + 1 < active.length) {
      const next = active[i + 1]!;
      const prev = i > 0 ? active[i - 1]! : undefined;
      if (
        prev &&
        ((prev.kind === "word" && prev.text.toUpperCase() === "WITH") || (prev.kind === "symbol" && prev.text === ",")) &&
        next.kind === "word" &&
        next.text.toUpperCase() === "AS"
      ) {
        cteNames.add(t.text.toLowerCase());
      }
    }
  }

  // Validate every FROM / JOIN table reference against the ontology tables + CTEs.
  for (let i = 0; i < active.length; i++) {
    const t = active[i]!;
    if (t.kind === "word") {
      const up = t.text.toUpperCase();
      if (up === "FROM" || up === "JOIN") {
        const next = active[i + 1];
        if (!next) throw new Error("SQL_MISSING_TABLE");
        if (next.kind === "symbol" && next.text === "(") continue; // derived table
        if (next.kind !== "word" && next.kind !== "ident") throw new Error(`SQL_INVALID_TABLE: ${next.text}`);
        const tbl = next.text.toLowerCase();
        if (!Object.hasOwn(RESIDENT_ONTOLOGY_TABLES, tbl) && !cteNames.has(tbl)) {
          throw new Error(`SQL_UNKNOWN_TABLE: ${next.text}`);
        }
      }
    }
  }

  // Rewrite ILIKE / NOT ILIKE -> LOWER(lhs) [NOT] LIKE LOWER(rhs) and backticks -> double quotes.
  const out: string[] = [];
  let i = 0;
  while (i < active.length) {
    const t = active[i]!;
    const isNotIlike =
      t.kind === "word" &&
      t.text.toUpperCase() === "NOT" &&
      i + 1 < active.length &&
      active[i + 1]!.kind === "word" &&
      active[i + 1]!.text.toUpperCase() === "ILIKE";
    const isIlike = t.kind === "word" && t.text.toUpperCase() === "ILIKE";
    if (isIlike || isNotIlike) {
      const lhsStart = exprTokenSpanStart(active, i);
      const lhsCount = i - lhsStart;
      const lhs = out.splice(out.length - lhsCount, lhsCount).join(" ");
      const rhsStart = isNotIlike ? i + 2 : i + 1;
      const rhsEnd = exprTokenSpanEnd(active, rhsStart);
      const rhs = active.slice(rhsStart, rhsEnd).map((tok) => tok.raw).join(" ");
      out.push(`LOWER(${lhs}) ${isNotIlike ? "NOT LIKE" : "LIKE"} LOWER(${rhs})`);
      i = rhsEnd;
      continue;
    }
    out.push(t.raw);
    i++;
  }

  return { sql: out.join(" "), maxResultRows };
}

// ---------------------------------------------------------------------------
// EDN parser for Ayatori Datalog queries
// ---------------------------------------------------------------------------

export interface EdnSymbol { readonly __edn: "sym"; readonly name: string }
export interface EdnKeyword { readonly __edn: "kw"; readonly name: string }
export interface EdnList { readonly __edn: "list"; readonly items: readonly EdnValue[] }
export type EdnValue =
  | null
  | boolean
  | number
  | string
  | EdnSymbol
  | EdnKeyword
  | EdnList
  | readonly EdnValue[]
  | ReadonlyMap<string, EdnValue>;

export const sym = (name: string): EdnSymbol => ({ __edn: "sym", name });
export const kw = (name: string): EdnKeyword => ({ __edn: "kw", name });
export const list = (...items: EdnValue[]): EdnList => ({ __edn: "list", items });

function isSym(v: unknown): v is EdnSymbol {
  return typeof v === "object" && v !== null && (v as EdnSymbol).__edn === "sym";
}
function isKw(v: unknown): v is EdnKeyword {
  return typeof v === "object" && v !== null && (v as EdnKeyword).__edn === "kw";
}
function isList(v: unknown): v is EdnList {
  return typeof v === "object" && v !== null && (v as EdnList).__edn === "list";
}

export function parseEdn(input: string): EdnValue {
  let i = 0;
  const n = input.length;

  function skipWs() {
    while (i < n) {
      const ch = input[i]!;
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === ",") { i++; continue; }
      if (ch === ";") { while (i < n && input[i] !== "\n") i++; continue; }
      break;
    }
  }

  function readString(): string {
    i++; // opening "
    let s = "";
    while (i < n) {
      const ch = input[i++]!;
      if (ch === '"') return s;
      if (ch === "\\") {
        const esc = input[i++]!;
        if (esc === "n") s += "\n";
        else if (esc === "t") s += "\t";
        else if (esc === "r") s += "\r";
        else if (esc === '"') s += '"';
        else if (esc === "\\") s += "\\";
        else if (esc === "u") { s += String.fromCharCode(parseInt(input.slice(i, i + 4), 16)); i += 4; }
        else s += esc;
      } else s += ch;
    }
    throw new Error("EDN_UNTERMINATED_STRING");
  }

  function readToken(): string {
    const start = i;
    while (i < n) {
      const ch = input[i]!;
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "," ||
          ch === "(" || ch === ")" || ch === "[" || ch === "]" || ch === "{" || ch === "}" ||
          ch === '"' || ch === ";") break;
      i++;
    }
    return input.slice(start, i);
  }

  function readForm(): EdnValue {
    skipWs();
    if (i >= n) throw new Error("EDN_UNEXPECTED_EOF");
    const ch = input[i]!;
    if (ch === "'") { i++; return readForm(); }
    if (ch === '"') return readString();
    if (ch === "[") {
      i++;
      const arr: EdnValue[] = [];
      for (;;) {
        skipWs();
        if (i >= n) throw new Error("EDN_UNTERMINATED_VECTOR");
        if (input[i] === "]") { i++; return arr; }
        arr.push(readForm());
      }
    }
    if (ch === "(") {
      i++;
      const items: EdnValue[] = [];
      for (;;) {
        skipWs();
        if (i >= n) throw new Error("EDN_UNTERMINATED_LIST");
        if (input[i] === ")") { i++; return { __edn: "list", items }; }
        items.push(readForm());
      }
    }
    if (ch === "{") {
      i++;
      const map = new Map<string, EdnValue>();
      for (;;) {
        skipWs();
        if (i >= n) throw new Error("EDN_UNTERMINATED_MAP");
        if (input[i] === "}") { i++; return map; }
        const k = readForm();
        const v = readForm();
        const keyStr = isKw(k) ? `:${k.name}` : isSym(k) ? k.name : String(k);
        map.set(keyStr, v);
      }
    }
    const tok = readToken();
    if (!tok) throw new Error(`EDN_UNEXPECTED_CHAR: ${ch}`);
    if (tok === "nil") return null;
    if (tok === "true") return true;
    if (tok === "false") return false;
    if (tok.startsWith(":")) return kw(tok.slice(1));
    if (/^-?\d+(\.\d+)?$/.test(tok)) return Number(tok);
    return sym(tok);
  }

  const val = readForm();
  skipWs();
  if (i < n) throw new Error("EDN_TRAILING_INPUT");
  return val;
}

// ---------------------------------------------------------------------------
// Ayatori Datalog AST & Compiler -> Read-only SQLite SQL over File/Tag/Link
// ---------------------------------------------------------------------------

export interface DatalogQuerySpec {
  readonly find: readonly (string | { readonly agg: string; readonly var: string })[];
  readonly in?: readonly string[];
  readonly where: readonly EdnValue[];
  readonly rules?: readonly EdnValue[];
  readonly orderBy?: readonly (readonly [string | { readonly agg: string; readonly var: string }, "asc" | "desc"])[];
  readonly limit?: number;
}

interface ParsedRuleDef {
  readonly name: string;
  readonly params: readonly string[];
  readonly body: readonly EdnValue[];
}

interface ParsedDatalog {
  readonly find: readonly (string | { readonly agg: string; readonly var: string })[];
  readonly inVars: readonly string[];
  readonly where: readonly EdnValue[];
  readonly rules: ReadonlyMap<string, readonly ParsedRuleDef[]>;
  readonly orderBy: readonly (readonly [number, "asc" | "desc"])[];
  readonly limit?: number;
}

const AGG_FNS = new Set(["count", "count-distinct", "sum", "avg", "min", "max"]);
const PRED_FNS = new Set(["<", ">", "<=", ">=", "=", "not=", "+", "-", "*", "/", "str", "starts-with?", "ends-with?", "includes?", "string<?", "lower-case", "upper-case", "ground"]);

function isLvarName(s: string): boolean {
  return s.startsWith("?") && s.length > 1;
}

function lvarOf(v: EdnValue): string | null {
  if (isSym(v) && isLvarName(v.name)) return v.name;
  if (typeof v === "string" && isLvarName(v)) return v;
  return null;
}

function isWildcard(v: EdnValue): boolean {
  return (isSym(v) && v.name === "_") || v === "_";
}

function kwName(v: EdnValue): string | null {
  if (isKw(v)) return v.name;
  if (typeof v === "string" && v.startsWith(":")) return v.slice(1);
  return null;
}

function findElemKey(el: string | { readonly agg: string; readonly var: string }): string {
  return typeof el === "string" ? el : `(${el.agg} ${el.var})`;
}

function normalizeFindElem(raw: EdnValue): string | { readonly agg: string; readonly var: string } {
  if (isList(raw) && raw.items.length === 2 && isSym(raw.items[0]) && AGG_FNS.has(raw.items[0].name)) {
    const v = lvarOf(raw.items[1]!);
    if (!v) throw new Error(`DATALOG_INVALID_AGGREGATE_VAR`);
    return { agg: raw.items[0].name, var: v };
  }
  const lv = lvarOf(raw);
  if (lv) return lv;
  throw new Error(`DATALOG_INVALID_FIND_ELEMENT`);
}

function parseDatalogQuery(input: string | DatalogQuerySpec): ParsedDatalog {
  if (typeof input === "string") {
    const edn = parseEdn(input);
    if (!(edn instanceof Map)) throw new Error("DATALOG_QUERY_MUST_BE_MAP");
    const rawFind = edn.get(":find");
    const rawWhere = edn.get(":where");
    if (!Array.isArray(rawFind) || rawFind.length === 0) throw new Error("DATALOG_MISSING_FIND");
    if (!Array.isArray(rawWhere)) throw new Error("DATALOG_MISSING_WHERE");

    const find = rawFind.map(normalizeFindElem);
    const rawIn = edn.get(":in");
    const inVars: string[] = [];
    if (rawIn !== undefined) {
      if (!Array.isArray(rawIn)) throw new Error("DATALOG_INVALID_IN");
      for (const x of rawIn) {
        if (isSym(x) && x.name === "$") continue;
        const lv = lvarOf(x);
        if (!lv) throw new Error("DATALOG_INVALID_IN_VAR");
        inVars.push(lv);
      }
    }

    const rules = parseRules(edn.get(":rules"));
    const orderBy = parseOrderBy(edn.get(":order-by"), find);
    const rawLimit = edn.get(":limit");
    const limit = rawLimit === undefined ? undefined : (typeof rawLimit === "number" && Number.isInteger(rawLimit) && rawLimit >= 0 ? rawLimit : (() => { throw new Error("DATALOG_INVALID_LIMIT"); })());
    return { find, inVars, where: rawWhere, rules, orderBy, limit };
  }

  const find = input.find;
  const inVars = input.in ?? [];
  const rules = parseRules(input.rules as EdnValue | undefined);
  const orderBy: [number, "asc" | "desc"][] = [];
  if (input.orderBy) {
    const findKeys = find.map(findElemKey);
    for (const [el, dir] of input.orderBy) {
      const idx = findKeys.indexOf(findElemKey(el));
      if (idx < 0) throw new Error("DATALOG_ORDER_BY_NOT_IN_FIND");
      orderBy.push([idx, dir]);
    }
  }
  return { find, inVars, where: input.where, rules, orderBy, limit: input.limit };
}

function parseRules(rawRules: EdnValue | undefined): Map<string, ParsedRuleDef[]> {
  const rules = new Map<string, ParsedRuleDef[]>();
  if (rawRules === undefined) return rules;
  if (!Array.isArray(rawRules)) throw new Error("DATALOG_INVALID_RULES");
  for (const def of rawRules) {
    if (!Array.isArray(def) || def.length < 2 || !isList(def[0]) || def[0].items.length < 2 || !isSym(def[0].items[0])) {
      throw new Error("DATALOG_INVALID_RULE_DEF");
    }
    const name = def[0].items[0].name;
    const params: string[] = [];
    for (let k = 1; k < def[0].items.length; k++) {
      const lv = lvarOf(def[0].items[k]!);
      if (!lv) throw new Error("DATALOG_INVALID_RULE_PARAM");
      params.push(lv);
    }
    const listForName = rules.get(name) ?? [];
    listForName.push({ name, params, body: def.slice(1) });
    rules.set(name, listForName);
  }
  return rules;
}

function parseOrderBy(rawOrder: EdnValue | undefined, find: readonly (string | { readonly agg: string; readonly var: string })[]): [number, "asc" | "desc"][] {
  if (rawOrder === undefined) return [];
  if (!Array.isArray(rawOrder)) throw new Error("DATALOG_INVALID_ORDER_BY");
  const findKeys = find.map(findElemKey);
  const res: [number, "asc" | "desc"][] = [];
  for (const spec of rawOrder) {
    let elem: EdnValue;
    let dir: "asc" | "desc" = "asc";
    if (Array.isArray(spec)) {
      if (spec.length !== 2) throw new Error("DATALOG_INVALID_ORDER_SPEC");
      elem = spec[0]!;
      const dk = kwName(spec[1]!);
      if (dk !== "asc" && dk !== "desc") throw new Error("DATALOG_INVALID_ORDER_DIR");
      dir = dk;
    } else {
      elem = spec;
    }
    const idx = findKeys.indexOf(findElemKey(normalizeFindElem(elem)));
    if (idx < 0) throw new Error("DATALOG_ORDER_BY_NOT_IN_FIND");
    res.push([idx, dir]);
  }
  return res;
}

type EntityKind = "File" | "Tag" | "Link";

const ATTR_TO_KINDS: Readonly<Record<string, readonly EntityKind[]>> = {
  "kotobase/coll": ["File", "Tag", "Link"],
  "kotobase/key": ["File", "Tag", "Link"],
  path: ["File", "Tag"],
  size: ["File"],
  mtime: ["File"],
  mode: ["File"],
  tagId: ["Tag"],
  tag: ["Tag"],
  linkId: ["Link"],
  src: ["Link"],
  dst: ["Link"],
};

function sqlLit(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("DATALOG_NON_FINITE_NUMBER");
    return String(v);
  }
  if (typeof v === "boolean") return v ? "1" : "0";
  return `'${String(v).replace(/'/g, "''")}'`;
}

function entityIdExpr(kind: EntityKind, alias: string): string {
  if (kind === "File") return `(':File/' || ${alias}.path)`;
  if (kind === "Tag") return `(':Tag/' || ${alias}.tagId)`;
  return `(':Link/' || ${alias}.linkId)`;
}

function attrExpr(kind: EntityKind, alias: string, attr: string): string {
  if (attr === "kotobase/coll") return sqlLit(kind);
  if (attr === "kotobase/key") {
    return kind === "File" ? `${alias}.path` : kind === "Tag" ? `${alias}.tagId` : `${alias}.linkId`;
  }
  if (kind === "File" && (attr === "path" || attr === "size" || attr === "mtime" || attr === "mode")) return `${alias}.${attr}`;
  if (kind === "Tag" && (attr === "tagId" || attr === "path" || attr === "tag")) return `${alias}.${attr}`;
  if (kind === "Link" && (attr === "linkId" || attr === "src" || attr === "dst")) return `${alias}.${attr}`;
  throw new Error(`DATALOG_UNKNOWN_ATTR: ${kind}.${attr}`);
}

interface CompileCtx {
  aliasSeq: number;
  cteSeq: number;
  ctes: string[];
  recursive: boolean;
  cteCache: Map<string, string>;
  rules: ReadonlyMap<string, readonly ParsedRuleDef[]>;
}

function isTripleClause(c: EdnValue): c is readonly [EdnValue, EdnValue, EdnValue] {
  return Array.isArray(c) && c.length === 3 && !isList(c[0]);
}

function isPredClause(c: EdnValue): c is readonly [EdnList] | readonly [EdnList, EdnValue] {
  return Array.isArray(c) && (c.length === 1 || c.length === 2) && isList(c[0]);
}

function isNotClause(c: EdnValue): c is EdnList {
  return isList(c) && c.items.length >= 2 && isSym(c.items[0]) && c.items[0].name === "not";
}

function isOrClause(c: EdnValue): c is EdnList {
  return isList(c) && c.items.length >= 2 && isSym(c.items[0]) && (c.items[0].name === "or" || c.items[0].name === "or-join");
}

function isRuleCall(c: EdnValue, rules: ReadonlyMap<string, readonly ParsedRuleDef[]>): c is EdnList {
  return isList(c) && c.items.length >= 2 && isSym(c.items[0]) && rules.has(c.items[0].name);
}

function inferEntityKinds(clauses: readonly EdnValue[]): Map<string, EntityKind> {
  const candidates = new Map<string, Set<EntityKind>>();
  const narrow = (v: string, allowed: readonly EntityKind[]) => {
    const cur = candidates.get(v);
    if (!cur) candidates.set(v, new Set(allowed));
    else for (const k of [...cur]) if (!allowed.includes(k)) cur.delete(k);
  };
  for (const c of clauses) {
    if (!isTripleClause(c)) continue;
    const ev = lvarOf(c[0]);
    const attr = kwName(c[1]);
    if (!ev || !attr) continue;
    if (attr === "kotobase/coll" && typeof c[2] === "string") {
      if (c[2] === "File" || c[2] === "Tag" || c[2] === "Link") narrow(ev, [c[2]]);
      else if (c[2] === "FileLink") narrow(ev, ["Link"]);
    } else if (Object.hasOwn(ATTR_TO_KINDS, attr)) {
      narrow(ev, ATTR_TO_KINDS[attr]!);
    }
  }
  const resolved = new Map<string, EntityKind>();
  for (const [v, set] of candidates) {
    if (set.size === 1) resolved.set(v, [...set][0]!);
    else if (set.has("File") && set.size === 2 && set.has("Tag")) {
      // Ambiguous only if ONLY `:path` was used on `?e` with no `:kotobase/coll` or distinguishing attribute.
      // Handled via UNION datom view if needed; mark absent here.
    }
  }
  return resolved;
}

function compilePredExpr(fnName: string, args: readonly string[]): string {
  switch (fnName) {
    case "<": case ">": case "<=": case ">=": case "=":
      if (args.length !== 2) throw new Error(`DATALOG_ARITY: ${fnName}`);
      return `(${args[0]} ${fnName} ${args[1]})`;
    case "not=":
      if (args.length !== 2) throw new Error("DATALOG_ARITY: not=");
      return `(${args[0]} <> ${args[1]})`;
    case "+": case "-": case "*": case "/":
      if (args.length < 2) throw new Error(`DATALOG_ARITY: ${fnName}`);
      return `(${args.join(` ${fnName} `)})`;
    case "str":
      return args.length === 0 ? "''" : `(${args.map((a) => `COALESCE(CAST(${a} AS TEXT), '')`).join(" || ")})`;
    case "includes?":
      if (args.length !== 2) throw new Error("DATALOG_ARITY: includes?");
      return `(instr(${args[0]}, ${args[1]}) > 0)`;
    case "starts-with?":
      if (args.length !== 2) throw new Error("DATALOG_ARITY: starts-with?");
      return `(${args[1]} = '' OR substr(${args[0]}, 1, length(${args[1]})) = ${args[1]})`;
    case "ends-with?":
      if (args.length !== 2) throw new Error("DATALOG_ARITY: ends-with?");
      return `(${args[1]} = '' OR (length(${args[0]}) >= length(${args[1]}) AND substr(${args[0]}, length(${args[0]}) - length(${args[1]}) + 1) = ${args[1]}))`;
    case "string<?":
      if (args.length !== 2) throw new Error("DATALOG_ARITY: string<?");
      return `(CAST(${args[0]} AS TEXT) < CAST(${args[1]} AS TEXT))`;
    case "lower-case":
      if (args.length !== 1) throw new Error("DATALOG_ARITY: lower-case");
      return `lower(${args[0]})`;
    case "upper-case":
      if (args.length !== 1) throw new Error("DATALOG_ARITY: upper-case");
      return `upper(${args[0]})`;
    case "ground":
      if (args.length !== 1) throw new Error("DATALOG_ARITY: ground");
      return args[0]!;
    default:
      throw new Error(`DATALOG_UNSUPPORTED_FN: ${fnName}`);
  }
}

interface CompiledConjunction {
  readonly from: string[];
  readonly where: string[];
  readonly env: Map<string, string>;
}

function sameStepStructure(
  baseBody: readonly EdnValue[],
  stepBody: readonly EdnValue[],
  baseMap: ReadonlyMap<string, string>,
): boolean {
  if (baseBody.length !== stepBody.length) return false;
  const norm = (form: EdnValue, map: ReadonlyMap<string, string>, local: Map<string, string>): string => {
    const lv = lvarOf(form);
    if (lv) {
      if (map.has(lv)) return `P:${map.get(lv)!}`;
      let loc = local.get(lv);
      if (!loc) { loc = `L${local.size}`; local.set(lv, loc); }
      return loc;
    }
    if (isKw(form)) return `K:${form.name}`;
    if (isSym(form)) return `S:${form.name}`;
    if (Array.isArray(form)) return `[${form.map((x) => norm(x, map, local)).join(",")}]`;
    if (isList(form)) return `(${form.items.map((x) => norm(x, map, local)).join(",")})`;
    return `V:${JSON.stringify(form)}`;
  };
  const stepMap = new Map<string, string>();
  for (const v of baseMap.values()) stepMap.set(v, v);
  const bLoc = new Map<string, string>();
  const sLoc = new Map<string, string>();
  for (let i = 0; i < baseBody.length; i++) {
    if (norm(baseBody[i]!, baseMap, bLoc) !== norm(stepBody[i]!, stepMap, sLoc)) return false;
  }
  return true;
}

function compileRuleCte(
  ctx: CompileCtx,
  ruleName: string,
  boundCols: ReadonlyMap<number, unknown>,
): { readonly cteName: string; readonly freeColIndices: readonly number[] } {
  const defs = ctx.rules.get(ruleName);
  if (!defs || defs.length === 0) throw new Error(`DATALOG_UNKNOWN_RULE: ${ruleName}`);
  const arity = defs[0]!.params.length;
  const boundEntries = [...boundCols.entries()].sort(([a], [b]) => a - b);
  const cacheKey = `${ruleName}|${JSON.stringify(boundEntries)}`;
  const freeColIndices = Array.from({ length: arity }, (_, i) => i).filter((i) => !boundCols.has(i));
  const cached = ctx.cteCache.get(cacheKey);
  if (cached) return { cteName: cached, freeColIndices };

  const selfRecursive = defs.some((d) =>
    d.body.some((c) => isList(c) && c.items.length >= 2 && isSym(c.items[0]) && c.items[0].name === ruleName),
  );

  // Check if recursive rule is left/right seeded linear recursion where a bound param stays invariant or shifts cleanly.
  // Classic transitive reachability:
  //   [(reach ?a ?b) base(?a, ?b)]
  //   [(reach ?a ?c) step(?a, ?b) (reach ?b ?c)]  (or step(?b, ?c) (reach ?a ?b))
  if (selfRecursive && arity === 2 && boundCols.size === 1) {
    const [boundIdx, boundVal] = boundEntries[0]!;
    const freeIdx = 1 - boundIdx;
    const baseDefs = defs.filter((d) => !d.body.some((c) => isList(c) && isSym(c.items[0]) && c.items[0].name === ruleName));
    const recDefs = defs.filter((d) => d.body.some((c) => isList(c) && isSym(c.items[0]) && c.items[0].name === ruleName));
    if (baseDefs.length > 0 && recDefs.length > 0) {
      // Check if every recursive def has exactly 1 self-call and shifts the bound position along a step relation.
      let seedable = true;
      for (const rd of recDefs) {
        const calls = rd.body.filter((c) => isList(c) && isSym(c.items[0]) && c.items[0].name === ruleName);
        if (calls.length !== 1) { seedable = false; break; }
        const call = calls[0] as EdnList;
        const pBound = rd.params[boundIdx]!;
        const pFree = rd.params[freeIdx]!;
        const cBound = lvarOf(call.items[1 + boundIdx]!);
        const cFree = lvarOf(call.items[1 + freeIdx]!);
        // Either (reach ?mid ?c) with step(?a, ?mid) [pBound in step, cFree === pFree],
        // or (reach ?a ?mid) with step(?mid, ?c) [cBound === pBound, cFree in step].
        if (!((cFree === pFree && cBound !== null && cBound !== pBound) || (cBound === pBound && cFree !== null && cFree !== pFree))) {
          seedable = false;
          break;
        }
      }
      if (seedable) {
        ctx.recursive = true;
        const cteName = `_r${ctx.cteSeq++}`;
        ctx.cteCache.set(cacheKey, cteName);
        const parts: string[] = [];
        for (const bd of baseDefs) {
          const seedEnv = new Map<string, string>([[bd.params[boundIdx]!, sqlLit(boundVal)]]);
          const compiled = compileConjunction(ctx, bd.body, seedEnv);
          const outExpr = compiled.env.get(bd.params[freeIdx]!);
          if (!outExpr) throw new Error(`DATALOG_UNBOUND_RULE_HEAD: ${ruleName}`);
          const fromSql = compiled.from.length ? ` FROM ${compiled.from.join(", ")}` : "";
          const whereSql = compiled.where.length ? ` WHERE ${compiled.where.join(" AND ")}` : "";
          parts.push(`SELECT ${outExpr} AS c0${fromSql}${whereSql}`);
        }
        for (const rd of recDefs) {
          const call = rd.body.find((c) => isList(c) && isSym(c.items[0]) && c.items[0].name === ruleName) as EdnList;
          const rest = rd.body.filter((c) => c !== call);
          const pBound = rd.params[boundIdx]!;
          const pFree = rd.params[freeIdx]!;
          const cBound = lvarOf(call.items[1 + boundIdx]!)!;
          const cFree = lvarOf(call.items[1 + freeIdx]!)!;
          const recAlias = `_t${ctx.aliasSeq++}`;
          if (cFree === pFree) {
            // Tail recursion: step(?a, ?mid) + reach(?mid, ?c) -> invert step direction from seed:
            // Actually reach(seed, x) = base(seed, x) U { y | reach(seed, m) AND step(m, y) } when base==step!
            // General sound rewrite:
            //   Let seed reach ?mid in base(seed, ?mid) -> wait: if base != step, we must track direction carefully!
            //   Notice: if step(pBound, cBound) and call is reach(cBound, pFree), then from seed:
            //   reach(seed, x) means seed -step->* m -base-> x!
            //   When base and step are identical (single-edge reachability), seed -step-> m -step->* x === seed -step->* m -step-> x!
            //   Let's check if base and step are structurally identical modulo var names!
            const stepAliasEnv = new Map<string, string>([[pBound, `${recAlias}.c0`]]);
            const compiled = compileConjunction(ctx, rest, stepAliasEnv);
            const nextExpr = compiled.env.get(cBound);
            if (!nextExpr) throw new Error(`DATALOG_UNBOUND_RULE_STEP: ${ruleName}`);
            const fromList = [`${cteName} ${recAlias}`, ...compiled.from];
            const whereSql = compiled.where.length ? ` WHERE ${compiled.where.join(" AND ")}` : "";
            const baseMap = new Map<string, string>([
              [baseDefs[0]!.params[boundIdx]!, pBound],
              [baseDefs[0]!.params[freeIdx]!, cBound],
            ]);
            if (baseDefs.length === 1 && recDefs.length === 1 && sameStepStructure(baseDefs[0]!.body, rest, baseMap)) {
              parts.push(`SELECT ${nextExpr} AS c0 FROM ${fromList.join(", ")}${whereSql}`);
            } else {
              seedable = false;
            }
          } else {
            // Left recursion: reach(seed, ?mid) + step(?mid, ?c) -> exact!
            const stepAliasEnv = new Map<string, string>([[cFree, `${recAlias}.c0`]]);
            const compiled = compileConjunction(ctx, rest, stepAliasEnv);
            const nextExpr = compiled.env.get(pFree);
            if (!nextExpr) throw new Error(`DATALOG_UNBOUND_RULE_STEP: ${ruleName}`);
            const fromList = [`${cteName} ${recAlias}`, ...compiled.from];
            const whereSql = compiled.where.length ? ` WHERE ${compiled.where.join(" AND ")}` : "";
            parts.push(`SELECT ${nextExpr} AS c0 FROM ${fromList.join(", ")}${whereSql}`);
          }
        }
        if (seedable) {
          ctx.ctes.push(`${cteName}(c0) AS (${parts.join(" UNION ")})`);
          return { cteName, freeColIndices };
        }
        ctx.cteCache.delete(cacheKey);
      }
    }
  }

  // Non-recursive (or general recursive) CTE:
  if (selfRecursive) ctx.recursive = true;
  const cteName = `_r${ctx.cteSeq++}`;
  ctx.cteCache.set(cacheKey, cteName);
  const colNames = freeColIndices.map((_, k) => `c${k}`);
  const parts: string[] = [];
  for (const def of defs) {
    const seedEnv = new Map<string, string>();
    for (const [idx, val] of boundEntries) seedEnv.set(def.params[idx]!, sqlLit(val));
    const compiled = compileConjunction(ctx, def.body, seedEnv, selfRecursive ? { ruleName, cteName, freeColIndices } : undefined);
    const selects = freeColIndices.map((idx, k) => {
      const ex = compiled.env.get(def.params[idx]!);
      if (!ex) throw new Error(`DATALOG_UNBOUND_RULE_HEAD: ${ruleName}`);
      return `${ex} AS c${k}`;
    });
    const fromSql = compiled.from.length ? ` FROM ${compiled.from.join(", ")}` : "";
    const whereSql = compiled.where.length ? ` WHERE ${compiled.where.join(" AND ")}` : "";
    parts.push(`SELECT ${selects.join(", ")}${fromSql}${whereSql}`);
  }
  ctx.ctes.push(`${cteName}(${colNames.join(", ")}) AS (${parts.join(" UNION ")})`);
  return { cteName, freeColIndices };
}

function compileConjunction(
  ctx: CompileCtx,
  clauses: readonly EdnValue[],
  initialEnv: ReadonlyMap<string, string>,
  selfRec?: { readonly ruleName: string; readonly cteName: string; readonly freeColIndices: readonly number[] },
): CompiledConjunction {
  const env = new Map<string, string>(initialEnv);
  const from: string[] = [];
  const where: string[] = [];
  const kinds = inferEntityKinds(clauses);
  const entityAliases = new Map<string, { readonly kind: EntityKind; readonly alias: string }>();

  const ensureEntity = (evar: string, kind: EntityKind): string => {
    const existing = entityAliases.get(evar);
    if (existing) {
      if (existing.kind !== kind) throw new Error(`DATALOG_ENTITY_KIND_CONFLICT: ${evar}`);
      return existing.alias;
    }
    const alias = `_e${ctx.aliasSeq++}`;
    const tbl = kind === "File" ? "file" : kind === "Tag" ? "tag" : "link";
    from.push(`${tbl} ${alias}`);
    const idEx = entityIdExpr(kind, alias);
    const prev = env.get(evar);
    if (prev) where.push(`(${idEx} = ${prev})`);
    else env.set(evar, idEx);
    entityAliases.set(evar, { kind, alias });
    return alias;
  };

  const bindTerm = (term: EdnValue, expr: string) => {
    if (isWildcard(term)) return;
    const lv = lvarOf(term);
    if (lv) {
      const prev = env.get(lv);
      if (prev) where.push(`(${expr} = ${prev})`);
      else env.set(lv, expr);
      return;
    }
    where.push(`(${expr} = ${sqlLit(term)})`);
  };

  for (const clause of clauses) {
    if (isTripleClause(clause)) {
      const [eTerm, aTerm, vTerm] = clause;
      const attr = kwName(aTerm);
      if (!attr || !Object.hasOwn(ATTR_TO_KINDS, attr)) {
        // Unknown attribute -> guaranteed empty result set (matches Ayatori!)
        where.push("1 = 0");
        continue;
      }
      const evar = lvarOf(eTerm);
      let kind: EntityKind | undefined;
      if (evar) {
        kind = kinds.get(evar);
        if (!kind && ATTR_TO_KINDS[attr]!.length === 1) kind = ATTR_TO_KINDS[attr]![0];
      } else if (typeof eTerm === "string" || isKw(eTerm)) {
        const s = isKw(eTerm) ? `:${eTerm.name}` : eTerm;
        if (s.startsWith(":File/")) kind = "File";
        else if (s.startsWith(":Tag/")) kind = "Tag";
        else if (s.startsWith(":Link/")) kind = "Link";
      }

      if (kind && evar) {
        const alias = ensureEntity(evar, kind);
        bindTerm(vTerm, attrExpr(kind, alias, attr));
      } else if (kind && !evar) {
        const alias = `_e${ctx.aliasSeq++}`;
        const tbl = kind === "File" ? "file" : kind === "Tag" ? "tag" : "link";
        from.push(`${tbl} ${alias}`);
        const eVal = isKw(eTerm) ? `:${eTerm.name}` : eTerm;
        if (!isWildcard(eTerm)) where.push(`(${entityIdExpr(kind, alias)} = ${sqlLit(eVal)})`);
        bindTerm(vTerm, attrExpr(kind, alias, attr));
      } else {
        // Multi-collection attribute (e.g. `:path` or `:kotobase/key` without `:kotobase/coll`)
        const allowedKinds = ATTR_TO_KINDS[attr]!;
        const subAlias = `_u${ctx.aliasSeq++}`;
        const unionParts = allowedKinds.map((k) => {
          const t = k === "File" ? "file" : k === "Tag" ? "tag" : "link";
          return `SELECT ${entityIdExpr(k, "x")} AS s, ${attrExpr(k, "x", attr)} AS o FROM ${t} x`;
        });
        from.push(`(${unionParts.join(" UNION ALL ")}) ${subAlias}`);
        bindTerm(eTerm, `${subAlias}.s`);
        bindTerm(vTerm, `${subAlias}.o`);
      }
      continue;
    }

    if (isPredClause(clause)) {
      const fnCall = clause[0];
      if (fnCall.items.length < 1 || !isSym(fnCall.items[0])) throw new Error("DATALOG_INVALID_PREDICATE");
      const fnName = fnCall.items[0].name;
      if (!PRED_FNS.has(fnName)) throw new Error(`DATALOG_UNALLOWLISTED_FN: ${fnName}`);
      const argSqls = fnCall.items.slice(1).map((a) => {
        const lv = lvarOf(a);
        if (lv) {
          const ex = env.get(lv);
          if (!ex) throw new Error(`DATALOG_UNBOUND_PREDICATE_VAR: ${lv}`);
          return ex;
        }
        return sqlLit(a);
      });
      const expr = compilePredExpr(fnName, argSqls);
      if (clause.length === 2) {
        bindTerm(clause[1], expr);
      } else {
        where.push(expr);
      }
      continue;
    }

    if (isNotClause(clause)) {
      if (clause.items.length !== 2) throw new Error("DATALOG_INVALID_NOT");
      const inner = clause.items[1]!;
      if (isRuleCall(inner, ctx.rules)) throw new Error("DATALOG_NEGATED_RULE_UNSUPPORTED");
      if (!isTripleClause(inner)) throw new Error("DATALOG_INVALID_NOT_CLAUSE");
      // Safe negation check: every lvar in (not [e a v]) MUST already be bound!
      for (const part of inner) {
        const lv = lvarOf(part);
        if (lv && !env.has(lv)) throw new Error(`DATALOG_UNSAFE_NEGATION: ${lv}`);
      }
      const sub = compileConjunction(ctx, [inner], env);
      const fromSql = sub.from.length ? ` FROM ${sub.from.join(", ")}` : "";
      const whereSql = sub.where.length ? ` WHERE ${sub.where.join(" AND ")}` : "";
      where.push(`NOT EXISTS (SELECT 1${fromSql}${whereSql})`);
      continue;
    }

    if (isOrClause(clause)) {
      const isOrJoin = isSym(clause.items[0]) && clause.items[0].name === "or-join";
      const branches = isOrJoin ? clause.items.slice(2) : clause.items.slice(1);
      const branchVars = isOrJoin
        ? (clause.items[1] as readonly EdnValue[]).map((x) => lvarOf(x)!).filter(Boolean)
        : [...new Set(branches.flatMap((b) => collectVars(b)))];
      const outVars = branchVars.filter((v) => !env.has(v));
      const allShared = branchVars;
      const subAlias = `_o${ctx.aliasSeq++}`;
      const unionSql = branches.map((b) => {
        const bClauses = isList(b) && isSym(b.items[0]) && b.items[0].name === "and" ? b.items.slice(1) : [b];
        const compiled = compileConjunction(ctx, bClauses, new Map());
        const cols = allShared.map((v, k) => {
          const ex = compiled.env.get(v) ?? env.get(v);
          if (!ex) throw new Error(`DATALOG_UNBOUND_OR_VAR: ${v}`);
          return `${ex} AS c${k}`;
        });
        const fromSql = compiled.from.length ? ` FROM ${compiled.from.join(", ")}` : "";
        const whereSql = compiled.where.length ? ` WHERE ${compiled.where.join(" AND ")}` : "";
        return `SELECT ${cols.join(", ")}${fromSql}${whereSql}`;
      });
      from.push(`(${unionSql.join(" UNION ")}) ${subAlias}`);
      for (let k = 0; k < allShared.length; k++) {
        const v = allShared[k]!;
        if (outVars.includes(v)) env.set(v, `${subAlias}.c${k}`);
        else where.push(`(${subAlias}.c${k} = ${env.get(v)!})`);
      }
      continue;
    }

    if (isRuleCall(clause, ctx.rules)) {
      const ruleName = (clause.items[0] as EdnSymbol).name;
      const args = clause.items.slice(1);
      if (selfRec && selfRec.ruleName === ruleName) {
        const alias = `_rc${ctx.aliasSeq++}`;
        from.push(`${selfRec.cteName} ${alias}`);
        for (let k = 0; k < selfRec.freeColIndices.length; k++) {
          const argIdx = selfRec.freeColIndices[k]!;
          bindTerm(args[argIdx]!, `${alias}.c${k}`);
        }
        continue;
      }
      // Check which arguments are bound to SQL literals (for bound-seed pushdown!)
      const boundCols = new Map<number, unknown>();
      for (let k = 0; k < args.length; k++) {
        const a = args[k]!;
        if (isWildcard(a)) continue;
        const lv = lvarOf(a);
        if (!lv) {
          boundCols.set(k, a);
        } else {
          const existing = env.get(lv);
          if (existing && /^'.*'$|^-?\d+(\.\d+)?$/.test(existing)) {
            boundCols.set(k, existing.startsWith("'") ? existing.slice(1, -1).replace(/''/g, "'") : Number(existing));
          }
        }
      }
      const { cteName, freeColIndices } = compileRuleCte(ctx, ruleName, boundCols);
      const alias = `_rc${ctx.aliasSeq++}`;
      from.push(`${cteName} ${alias}`);
      for (let k = 0; k < freeColIndices.length; k++) {
        bindTerm(args[freeColIndices[k]!]!, `${alias}.c${k}`);
      }
      continue;
    }

    throw new Error(`DATALOG_UNSUPPORTED_CLAUSE`);
  }

  return { from, where, env };
}

function collectVars(form: EdnValue): string[] {
  const lv = lvarOf(form);
  if (lv) return [lv];
  if (Array.isArray(form)) return form.flatMap(collectVars);
  if (isList(form)) return form.items.flatMap(collectVars);
  return [];
}

export function compileDatalogToSql(
  query: string | DatalogQuerySpec,
  inputs: readonly unknown[] = [],
): { readonly sql: string; readonly ordered: boolean; readonly hasAggregates: boolean } {
  const parsed = parseDatalogQuery(query);
  if (parsed.inVars.length !== inputs.length) {
    throw new Error(`DATALOG_INPUT_ARITY: expected ${parsed.inVars.length}, got ${inputs.length}`);
  }
  const initialEnv = new Map<string, string>();
  for (let i = 0; i < parsed.inVars.length; i++) {
    initialEnv.set(parsed.inVars[i]!, sqlLit(inputs[i]));
  }
  const ctx: CompileCtx = { aliasSeq: 0, cteSeq: 0, ctes: [], recursive: false, cteCache: new Map(), rules: parsed.rules };
  const compiled = compileConjunction(ctx, parsed.where, initialEnv);

  const hasAggregates = parsed.find.some((f) => typeof f !== "string");
  const groupVars = parsed.find.filter((f): f is string => typeof f === "string");

  const selectCols = parsed.find.map((f, idx) => {
    if (typeof f === "string") {
      const ex = compiled.env.get(f);
      if (!ex) throw new Error(`DATALOG_UNBOUND_FIND_VAR: ${f}`);
      return `${ex} AS f${idx}`;
    }
    const ex = compiled.env.get(f.var);
    if (!ex) throw new Error(`DATALOG_UNBOUND_FIND_VAR: ${f.var}`);
    if (f.agg === "count") return `COUNT(${ex}) AS f${idx}`;
    if (f.agg === "count-distinct") return `COUNT(DISTINCT ${ex}) AS f${idx}`;
    if (f.agg === "sum") return `COALESCE(SUM(${ex}), 0) AS f${idx}`;
    if (f.agg === "avg") return `AVG(CAST(${ex} AS REAL)) AS f${idx}`;
    if (f.agg === "min") return `MIN(${ex}) AS f${idx}`;
    if (f.agg === "max") return `MAX(${ex}) AS f${idx}`;
    throw new Error(`DATALOG_UNKNOWN_AGG: ${f.agg}`);
  });

  const fromSql = compiled.from.length ? ` FROM ${compiled.from.join(", ")}` : "";
  const whereSql = compiled.where.length ? ` WHERE ${compiled.where.join(" AND ")}` : "";
  const groupSql = hasAggregates && groupVars.length > 0
    ? ` GROUP BY ${groupVars.map((v) => compiled.env.get(v)!).join(", ")}`
    : "";
  const orderSql = parsed.orderBy.length > 0
    ? ` ORDER BY ${parsed.orderBy.map(([idx, dir]) => `f${idx} ${dir.toUpperCase()}`).join(", ")}`
    : "";
  const limitSql = parsed.limit !== undefined ? ` LIMIT ${parsed.limit}` : "";

  const withSql = ctx.ctes.length > 0 ? `WITH ${ctx.recursive ? "RECURSIVE " : ""}${ctx.ctes.join(", ")} ` : "";
  const distinct = hasAggregates ? "" : "DISTINCT ";
  const sql = `${withSql}SELECT ${distinct}${selectCols.join(", ")}${fromSql}${whereSql}${groupSql}${orderSql}${limitSql}`;
  const ordered = parsed.orderBy.length > 0 || parsed.limit !== undefined;
  return { sql, ordered, hasAggregates };
}

// ---------------------------------------------------------------------------
// Visibility-exact Datalog evaluator (used when caller passes a custom visible?)
// ---------------------------------------------------------------------------

function evalPredValue(fnName: string, args: readonly unknown[]): unknown {
  switch (fnName) {
    case "<": return (args[0] as number) < (args[1] as number);
    case ">": return (args[0] as number) > (args[1] as number);
    case "<=": return (args[0] as number) <= (args[1] as number);
    case ">=": return (args[0] as number) >= (args[1] as number);
    case "=": return args[0] === args[1];
    case "not=": return args[0] !== args[1];
    case "+": return args.reduce((a: number, b) => a + Number(b), 0);
    case "-": return Number(args[0]) - Number(args[1]);
    case "*": return args.reduce((a: number, b) => a * Number(b), 1);
    case "/": return Number(args[0]) / Number(args[1]);
    case "str": return args.map((a) => (a == null ? "" : String(a))).join("");
    case "includes?": return String(args[0]).includes(String(args[1]));
    case "starts-with?": return String(args[0]).startsWith(String(args[1]));
    case "ends-with?": return String(args[0]).endsWith(String(args[1]));
    case "string<?": return String(args[0]) < String(args[1]);
    case "lower-case": return String(args[0]).toLowerCase();
    case "upper-case": return String(args[0]).toUpperCase();
    case "ground": return args[0];
    default: throw new Error(`DATALOG_UNALLOWLISTED_FN: ${fnName}`);
  }
}

function evalDatalogInMemory(
  datoms: readonly Datom[],
  parsed: ParsedDatalog,
  inputs: readonly unknown[],
): (readonly SqlValue[])[] {
  type Binding = Record<string, SqlValue>;
  const byP = new Map<string, Datom[]>();
  const byPO = new Map<string, Datom[]>();
  const bySP = new Map<string, Datom[]>();
  for (const d of datoms) {
    let arr = byP.get(d.p);
    if (!arr) { arr = []; byP.set(d.p, arr); }
    arr.push(d);
    const poKey = `${d.p}\0${typeof d.o}\0${d.o}`;
    let po = byPO.get(poKey);
    if (!po) { po = []; byPO.set(poKey, po); }
    po.push(d);
    const spKey = `${d.s}\0${d.p}`;
    let sp = bySP.get(spKey);
    if (!sp) { sp = []; bySP.set(spKey, sp); }
    sp.push(d);
  }

  const scanTriple = (s: unknown, p: string, o: unknown): readonly Datom[] => {
    if (s !== undefined && o !== undefined) return (bySP.get(`${s}\0${p}`) ?? []).filter((d) => d.o === o);
    if (s !== undefined) return bySP.get(`${s}\0${p}`) ?? [];
    if (o !== undefined) return byPO.get(`${p}\0${typeof o}\0${o}`) ?? [];
    return byP.get(p) ?? [];
  };

  const resolve = (term: EdnValue, b: Binding): { bound: boolean; val?: SqlValue; lvar?: string } => {
    if (isWildcard(term)) return { bound: false };
    const lv = lvarOf(term);
    if (lv) return Object.hasOwn(b, lv) ? { bound: true, val: b[lv], lvar: lv } : { bound: false, lvar: lv };
    const val = isKw(term) ? `:${term.name}` : (term as SqlValue);
    return { bound: true, val };
  };

  const evalClauses = (
    clauses: readonly EdnValue[],
    seed: readonly Binding[],
    ruleTables: ReadonlyMap<string, readonly (readonly SqlValue[])[]>,
  ): Binding[] => {
    let cur: Binding[] = [...seed];
    for (const c of clauses) {
      if (cur.length === 0) return [];
      if (isTripleClause(c)) {
        const attr = kwName(c[1]);
        if (!attr) return [];
        const next: Binding[] = [];
        for (const b of cur) {
          const rs = resolve(c[0], b);
          const ro = resolve(c[2], b);
          for (const d of scanTriple(rs.bound ? rs.val : undefined, attr, ro.bound ? ro.val : undefined)) {
            if (rs.lvar && !rs.bound && ro.lvar && !ro.bound && rs.lvar === ro.lvar && d.s !== d.o) continue;
            const nb: Binding = { ...b };
            if (rs.lvar && !rs.bound) nb[rs.lvar] = d.s;
            if (ro.lvar && !ro.bound) nb[ro.lvar] = d.o;
            next.push(nb);
          }
        }
        cur = next;
      } else if (isPredClause(c)) {
        const fnName = (c[0].items[0] as EdnSymbol).name;
        if (!PRED_FNS.has(fnName)) throw new Error(`DATALOG_UNALLOWLISTED_FN: ${fnName}`);
        const next: Binding[] = [];
        for (const b of cur) {
          const vals = c[0].items.slice(1).map((a) => {
            const r = resolve(a, b);
            if (!r.bound) throw new Error(`DATALOG_UNBOUND_PREDICATE_VAR: ${r.lvar}`);
            return r.val;
          });
          const res = evalPredValue(fnName, vals);
          if (c.length === 2) {
            const target = resolve(c[1], b);
            if (target.bound) { if (target.val === res) next.push(b); }
            else if (target.lvar) next.push({ ...b, [target.lvar]: res as SqlValue });
            else next.push(b);
          } else if (res) next.push(b);
        }
        cur = next;
      } else if (isNotClause(c)) {
        const inner = c.items[1]!;
        if (isRuleCall(inner, parsed.rules)) throw new Error("DATALOG_NEGATED_RULE_UNSUPPORTED");
        if (!isTripleClause(inner)) throw new Error("DATALOG_INVALID_NOT_CLAUSE");
        for (const part of inner) {
          const lv = lvarOf(part);
          if (lv && cur.some((b) => !Object.hasOwn(b, lv))) throw new Error(`DATALOG_UNSAFE_NEGATION: ${lv}`);
        }
        cur = cur.filter((b) => evalClauses([inner], [b], ruleTables).length === 0);
      } else if (isOrClause(c)) {
        const isOrJoin = isSym(c.items[0]) && c.items[0].name === "or-join";
        const branches = isOrJoin ? c.items.slice(2) : c.items.slice(1);
        const next: Binding[] = [];
        for (const b of cur) {
          for (const br of branches) {
            const bClauses = isList(br) && isSym(br.items[0]) && br.items[0].name === "and" ? br.items.slice(1) : [br];
            next.push(...evalClauses(bClauses, [b], ruleTables));
          }
        }
        cur = next;
      } else if (isRuleCall(c, parsed.rules)) {
        const rname = (c.items[0] as EdnSymbol).name;
        const rows = ruleTables.get(rname) ?? [];
        const args = c.items.slice(1);
        const next: Binding[] = [];
        for (const b of cur) {
          for (const row of rows) {
            let ok = true;
            const nb: Binding = { ...b };
            for (let k = 0; k < args.length; k++) {
              const r = resolve(args[k]!, nb);
              if (r.bound) { if (r.val !== row[k]) { ok = false; break; } }
              else if (r.lvar) nb[r.lvar] = row[k]!;
            }
            if (ok) next.push(nb);
          }
        }
        cur = next;
      }
    }
    return cur;
  };

  // Semi-naive fixpoint for rules
  const ruleTables = new Map<string, (readonly SqlValue[])[]>();
  const ruleSeen = new Map<string, Set<string>>();
  for (const name of parsed.rules.keys()) { ruleTables.set(name, []); ruleSeen.set(name, new Set()); }
  for (let iter = 0; iter < 1000; iter++) {
    let changed = false;
    for (const [name, defs] of parsed.rules) {
      const seen = ruleSeen.get(name)!;
      const tbl = ruleTables.get(name)!;
      for (const def of defs) {
        for (const b of evalClauses(def.body, [{}], ruleTables)) {
          const tuple = def.params.map((p) => b[p] ?? null);
          const key = JSON.stringify(tuple);
          if (!seen.has(key)) { seen.add(key); tbl.push(tuple); changed = true; }
        }
      }
    }
    if (!changed) break;
  }

  const initBinding: Binding = {};
  for (let i = 0; i < parsed.inVars.length; i++) initBinding[parsed.inVars[i]!] = inputs[i] as SqlValue;
  const bindings = evalClauses(parsed.where, [initBinding], ruleTables);

  const hasAgg = parsed.find.some((f) => typeof f !== "string");
  let rows: (readonly SqlValue[])[];
  if (hasAgg) {
    const groupVars = parsed.find.filter((f): f is string => typeof f === "string");
    const groups = new Map<string, Binding[]>();
    if (groupVars.length === 0) {
      groups.set("", bindings);
    } else {
      for (const b of bindings) {
        const key = JSON.stringify(groupVars.map((v) => b[v] ?? null));
        let g = groups.get(key);
        if (!g) { g = []; groups.set(key, g); }
        g.push(b);
      }
    }
    rows = [];
    for (const g of groups.values()) {
      rows.push(parsed.find.map((f) => {
        if (typeof f === "string") return g[0]![f] ?? null;
        const vals = g.map((b) => b[f.var]).filter((v) => v !== undefined && v !== null);
        if (f.agg === "count") return g.filter((b) => Object.hasOwn(b, f.var)).length;
        if (f.agg === "count-distinct") return new Set(vals).size;
        if (f.agg === "sum") return vals.reduce((a: number, v) => a + Number(v), 0);
        if (f.agg === "avg") return vals.length ? vals.reduce((a: number, v) => a + Number(v), 0) / vals.length : null;
        if (f.agg === "min") return vals.length ? vals.reduce((a, v) => (v < a ? v : a)) : null;
        if (f.agg === "max") return vals.length ? vals.reduce((a, v) => (v > a ? v : a)) : null;
        return null;
      }));
    }
  } else {
    const seen = new Set<string>();
    rows = [];
    for (const b of bindings) {
      const tuple = parsed.find.map((f) => b[f as string] ?? null);
      const key = JSON.stringify(tuple);
      if (!seen.has(key)) { seen.add(key); rows.push(tuple); }
    }
  }

  if (parsed.orderBy.length > 0) {
    rows.sort((a, b) => {
      for (const [idx, dir] of parsed.orderBy) {
        const av = a[idx]!;
        const bv = b[idx]!;
        if (av === bv) continue;
        const cmp = av === null ? -1 : bv === null ? 1 : av < bv ? -1 : 1;
        return dir === "asc" ? cmp : -cmp;
      }
      return 0;
    });
  }
  if (parsed.limit !== undefined) rows = rows.slice(0, parsed.limit);
  return rows;
}

// ---------------------------------------------------------------------------
// Resident Query Client over persistent `awaifs ask SOCKET session`
// ---------------------------------------------------------------------------

interface PendingCall {
  readonly resolve: (line: string) => void;
  readonly reject: (err: Error) => void;
}

export interface ResidentQuerySession {
  sql(query: string, limits?: SqlLimits): Promise<SqlResult>;
  sqlRaw(query: string, limits?: SqlLimits): Promise<SqlRawResult>;
  datalog(query: string | DatalogQuerySpec, visible: VisibilityPredicate, inputs?: readonly unknown[]): Promise<(readonly SqlValue[])[]>;
  close(): Promise<void>;
}

export function openResidentQuery(awaifsBin: string, socketPath: string): ResidentQuerySession {
  const proc: ChildProcessWithoutNullStreams = spawn(awaifsBin, ["ask", socketPath, "session"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let closed = false;
  let closeErr: Error | null = null;
  let stdoutBuf = "";
  let stderrText = "";
  const pending: PendingCall[] = [];

  const failAll = (err: Error) => {
    closed = true;
    closeErr = err;
    while (pending.length > 0) pending.shift()!.reject(err);
  };

  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk: string) => {
    stdoutBuf += chunk;
    let nl = stdoutBuf.indexOf("\n");
    while (nl >= 0) {
      const line = stdoutBuf.slice(0, nl);
      stdoutBuf = stdoutBuf.slice(nl + 1);
      const next = pending.shift();
      if (next) next.resolve(line);
      nl = stdoutBuf.indexOf("\n");
    }
  });
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (chunk: string) => { stderrText += chunk; });
  proc.on("error", (err) => failAll(new Error(`RESIDENT_SESSION_ERROR: ${err.message}`)));
  proc.on("close", (code, sig) => {
    failAll(new Error(`RESIDENT_SESSION_CLOSED: code=${code} sig=${sig} ${stderrText.trim()}`.trim()));
  });

  const sendRawSql = (sql: string): Promise<SqlRawResult> => {
    if (closed) return Promise.reject(closeErr ?? new Error("RESIDENT_SESSION_CLOSED"));
    return new Promise<string>((resolve, reject) => {
      pending.push({ resolve, reject });
      proc.stdin.write(`${sql}\0`, (err) => {
        if (err) failAll(new Error(`RESIDENT_SESSION_WRITE_ERROR: ${err.message}`));
      });
    }).then((line) => {
      const parsed = JSON.parse(line) as
        | { ok: true; columns: string[]; rows: SqlValue[][] }
        | { ok: false; error: string };
      if (!parsed.ok) throw new Error(`SQL_ERROR: ${parsed.error}`);
      return { columns: parsed.columns, rows: parsed.rows };
    });
  };

  const toObjects = (raw: SqlRawResult): SqlResult => {
    const { columns, rows } = raw;
    const objects = rows.map((r) => {
      const obj: Record<string, SqlValue> = {};
      for (let i = 0; i < columns.length; i++) obj[columns[i]!] = r[i] ?? null;
      return obj;
    });
    return { columns, rows: objects, rowCount: objects.length };
  };

  return {
    async sqlRaw(query: string, limits?: SqlLimits): Promise<SqlRawResult> {
      const { sql, maxResultRows } = validateAndRewriteOntologySql(query, limits);
      const raw = await sendRawSql(sql);
      if (raw.rows.length > maxResultRows) throw new Error("SQL_RESULT_LIMIT_EXCEEDED");
      return raw;
    },

    async sql(query: string, limits?: SqlLimits): Promise<SqlResult> {
      const raw = await this.sqlRaw(query, limits);
      return toObjects(raw);
    },

    async datalog(
      query: string | DatalogQuerySpec,
      visible: VisibilityPredicate,
      inputs: readonly unknown[] = [],
    ): Promise<(readonly SqlValue[])[]> {
      if (typeof visible !== "function") throw new Error("visibility-predicate-required");
      if (visible === ALLOW_ALL) {
        const { sql } = compileDatalogToSql(query, inputs);
        const raw = await sendRawSql(sql);
        return raw.rows.map((r) => [...r]);
      }
      // Custom visibility predicate: fetch datoms from the same resident index and filter every datom!
      const parsed = parseDatalogQuery(query);
      if (parsed.inVars.length !== inputs.length) {
        throw new Error(`DATALOG_INPUT_ARITY: expected ${parsed.inVars.length}, got ${inputs.length}`);
      }
      const [filesRes, tagsRes, linksRes] = await Promise.all([
        sendRawSql("SELECT path, size, mtime, mode FROM file"),
        sendRawSql("SELECT tagId, path, tag FROM tag"),
        sendRawSql("SELECT linkId, src, dst FROM link"),
      ]);
      const datoms: Datom[] = [];
      const emit = (s: string, p: string, o: string | number) => {
        const d: Datom = { s, p, o };
        if (visible(d)) datoms.push(d);
      };
      for (const [path, size, mtime, mode] of filesRes.rows) {
        const s = `:File/${path}`;
        emit(s, "kotobase/coll", "File");
        emit(s, "kotobase/key", path as string);
        emit(s, "path", path as string);
        emit(s, "size", size as number);
        emit(s, "mtime", mtime as number);
        emit(s, "mode", mode as number);
      }
      for (const [tagId, path, tag] of tagsRes.rows) {
        const s = `:Tag/${tagId}`;
        emit(s, "kotobase/coll", "Tag");
        emit(s, "kotobase/key", tagId as string);
        emit(s, "tagId", tagId as string);
        emit(s, "path", path as string);
        emit(s, "tag", tag as string);
      }
      for (const [linkId, src, dst] of linksRes.rows) {
        const s = `:Link/${linkId}`;
        emit(s, "kotobase/coll", "Link");
        emit(s, "kotobase/key", linkId as string);
        emit(s, "linkId", linkId as string);
        emit(s, "src", src as string);
        emit(s, "dst", dst as string);
      }
      return evalDatalogInMemory(datoms, parsed, inputs);
    },

    close(): Promise<void> {
      if (closed) return Promise.resolve();
      return new Promise<void>((resolve) => {
        proc.once("close", () => resolve());
        proc.stdin.end();
      });
    },
  };
}

/** One-shot read-only Ontology SQL over a running `awaifs serve` socket. */
export function querySqlOnce(awaifsBin: string, socketPath: string, query: string, limits?: SqlLimits): SqlResult {
  const { sql, maxResultRows } = validateAndRewriteOntologySql(query, limits);
  const out = execFileSync(awaifsBin, ["ask", socketPath, "sql", sql], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const parsed = JSON.parse(out.trim()) as { ok: true; columns: string[]; rows: SqlValue[][] } | { ok: false; error: string };
  if (!parsed.ok) throw new Error(`SQL_ERROR: ${parsed.error}`);
  if (parsed.rows.length > maxResultRows) throw new Error("SQL_RESULT_LIMIT_EXCEEDED");
  const rows = parsed.rows.map((r) => {
    const obj: Record<string, SqlValue> = {};
    for (let i = 0; i < parsed.columns.length; i++) obj[parsed.columns[i]!] = r[i] ?? null;
    return obj;
  });
  return { columns: parsed.columns, rows, rowCount: rows.length };
}

/** Standalone read-only Ontology SQL directly on an encrypted drive (no `serve` running). */
export function querySqlDrive(awaifsBin: string, drivePath: string, keyPath: string, query: string, limits?: SqlLimits): SqlResult {
  const { sql, maxResultRows } = validateAndRewriteOntologySql(query, limits);
  const out = execFileSync(awaifsBin, ["sql", drivePath, keyPath, sql], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const parsed = JSON.parse(out.trim()) as { ok: true; columns: string[]; rows: SqlValue[][] } | { ok: false; error: string };
  if (!parsed.ok) throw new Error(`SQL_ERROR: ${parsed.error}`);
  if (parsed.rows.length > maxResultRows) throw new Error("SQL_RESULT_LIMIT_EXCEEDED");
  const rows = parsed.rows.map((r) => {
    const obj: Record<string, SqlValue> = {};
    for (let i = 0; i < parsed.columns.length; i++) obj[parsed.columns[i]!] = r[i] ?? null;
    return obj;
  });
  return { columns: parsed.columns, rows, rowCount: rows.length };
}

if (import.meta.main) {
  const [mode, awaifsBin, socketPath, queryText, ...rawInputs] = process.argv.slice(2);
  if (!mode || !awaifsBin || !socketPath || !queryText) {
    console.error("Usage: node osdk/query.mts sql|datalog AWAIFS_BIN SOCKET QUERY [INPUT...]");
    process.exit(2);
  }
  const session = openResidentQuery(awaifsBin, socketPath);
  try {
    if (mode === "sql") {
      console.log(JSON.stringify(await session.sql(queryText)));
    } else if (mode === "datalog") {
      console.log(JSON.stringify(await session.datalog(queryText, ALLOW_ALL, rawInputs)));
    } else {
      throw new Error(`Unknown mode: ${mode}`);
    }
  } finally {
    await session.close();
  }
}
