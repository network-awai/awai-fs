import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { $Objects } from "./sdk/dist/index.js";
import {
  ALLOW_ALL,
  compileDatalogToSql,
  parseEdn,
  RESIDENT_ONTOLOGY_TABLES,
  validateAndRewriteOntologySql,
} from "./query.mts";

const osdkDir = import.meta.dirname;

test("ontology.mts defines File, Tag, and Link (FileLink) with expected properties and links", async () => {
  assert.ok($Objects.File, "File object exported in generated SDK");
  assert.ok($Objects.Tag, "Tag object exported in generated SDK");
  assert.ok($Objects.FileLink, "FileLink (displayName Link) object exported in generated SDK");

  const raw = JSON.parse(await readFile(join(osdkDir, "ontology.json"), "utf8")) as {
    ontology: {
      objectTypes: Record<string, { objectType: { apiName: string; displayMetadata: { displayName: string }; primaryKeys: string[]; propertyTypes: Record<string, unknown> } }>;
      linkTypes: Record<string, unknown>;
    };
  };
  const objects = Object.values(raw.ontology.objectTypes).map((x) => x.objectType);
  const byApi = new Map(objects.map((o) => [o.apiName, o]));

  const file = byApi.get("File");
  assert.ok(file);
  assert.deepEqual(file.primaryKeys, ["path"]);
  assert.deepEqual(Object.keys(file.propertyTypes).sort(), ["mode", "mtime", "path", "size"]);

  const tag = byApi.get("Tag");
  assert.ok(tag);
  assert.deepEqual(tag.primaryKeys, ["tagId"]);
  assert.deepEqual(Object.keys(tag.propertyTypes).sort(), ["path", "tag", "tagId"]);

  const link = byApi.get("FileLink");
  assert.ok(link);
  assert.equal(link.displayMetadata.displayName, "Link");
  assert.deepEqual(link.primaryKeys, ["linkId"]);
  assert.deepEqual(Object.keys(link.propertyTypes).sort(), ["dst", "linkId", "src"]);

  const linkIds = new Set(Object.keys(raw.ontology.linkTypes));
  for (const expected of ["file-tags", "file-outgoing-links", "file-incoming-links"]) {
    assert.ok(linkIds.has(expected), `missing linkType ${expected}`);
  }
  assert.deepEqual(Object.keys(RESIDENT_ONTOLOGY_TABLES).sort(), ["file", "filelink", "link", "tag"]);
});

test("validateAndRewriteOntologySql allows read-only queries and refuses writes, DDL, PRAGMA, stacked SQL, and unknown tables", () => {
  const ok1 = validateAndRewriteOntologySql("SELECT path AS p FROM Tag WHERE tag = 'project=42'");
  assert.match(ok1.sql, /^SELECT path AS p FROM Tag/);

  const okIlike = validateAndRewriteOntologySql("SELECT path FROM File WHERE path ILIKE '%FILE-0424%'");
  assert.equal(okIlike.sql, "SELECT path FROM File WHERE LOWER(path) LIKE LOWER('%FILE-0424%')");

  const okBacktick = validateAndRewriteOntologySql("SELECT `path` FROM `File` WHERE `size` > 0;");
  assert.equal(okBacktick.sql, 'SELECT "path" FROM "File" WHERE "size" > 0');

  const okCte = validateAndRewriteOntologySql("WITH t AS (SELECT path FROM Tag WHERE tag = 'a') SELECT path FROM t");
  assert.match(okCte.sql, /^WITH t AS/);

  const refused = [
    "",
    "INSERT INTO File VALUES ('a', 1, 1, 420)",
    "UPDATE File SET size = 0",
    "DELETE FROM Tag",
    "DROP TABLE Link",
    "CREATE TABLE evil (x INT)",
    "PRAGMA query_only = OFF",
    "SELECT * FROM sqlite_master",
    "SELECT * FROM pragma_table_list",
    "SELECT * FROM File; SELECT * FROM Tag",
    "SELECT * FROM unknown_table",
    "WITH RECURSIVE r(x) AS (SELECT 1 UNION SELECT x+1 FROM r WHERE x < 5) SELECT x FROM r",
    "ATTACH DATABASE ':memory:' AS x",
  ];
  for (const bad of refused) {
    assert.throws(() => validateAndRewriteOntologySql(bad), `expected refusal for: ${bad}`);
  }

  // Caller cannot escalate maxResultRows above 10,000.
  assert.equal(validateAndRewriteOntologySql("SELECT path FROM File", { maxResultRows: 999_999 }).maxResultRows, 10_000);
});

test("parseEdn and compileDatalogToSql compile Ayatori queries, recursive rules, aggregates, and safe negation", () => {
  const edn = parseEdn('{:find [?p] :in [?s] :where [[?t :tag ?s] [?t :path ?p]]}');
  assert.ok(edn instanceof Map);

  const c1 = compileDatalogToSql('{:find [?p] :where [[?t :tag "project=42"] [?t :path ?p]]}');
  assert.match(c1.sql, /FROM tag _e0/);
  assert.equal(c1.ordered, false);

  const c2 = compileDatalogToSql(
    '{:find [?dst] :in [?s] :where [(reach ?s ?dst)] :rules [[(reach ?a ?b) [?l :src ?a] [?l :dst ?b]] [(reach ?a ?c) [?l :src ?a] [?l :dst ?b] (reach ?b ?c)]]}',
    ["d99/file-09999.txt"],
  );
  assert.match(c2.sql, /^WITH RECURSIVE /);
  assert.match(c2.sql, /d99\/file-09999\.txt/);

  const c3 = compileDatalogToSql(
    '{:find [?p (count ?t)] :where [[?t :path ?p] [?t :tag _]] :order-by [[(count ?t) :desc] [?p :asc]] :limit 5}',
  );
  assert.equal(c3.ordered, true);
  assert.equal(c3.hasAggregates, true);
  assert.match(c3.sql, /GROUP BY .* ORDER BY .* LIMIT 5$/);

  // Unsafe negation and negated rules must be refused.
  assert.throws(
    () => compileDatalogToSql('{:find [?p] :where [[?f :kotobase/coll "File"] [?f :path ?p] (not [?other :tag "x"])]}'),
    /DATALOG_UNSAFE_NEGATION/,
  );
  assert.throws(
    () => compileDatalogToSql('{:find [?p] :where [[?f :kotobase/coll "File"] [?f :path ?p] (not (r ?p))] :rules [[(r ?x) [?t :path ?x]]]}'),
    /DATALOG_NEGATED_RULE_UNSUPPORTED/,
  );

  // ALLOW_ALL is an explicit predicate function.
  assert.equal(ALLOW_ALL({ s: ":File/a", p: "path", o: "a" }), true);
});
