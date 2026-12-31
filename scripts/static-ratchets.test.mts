import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  AUTHORITY_INVARIANTS,
  BASELINE_SCHEMA,
  DEFAULT_BASELINE_REL,
  RATCHET_IDS,
  RATCHET_SCHEMA,
  computeUpdatedBaseline,
  evaluateRatchets,
  scanRepository,
  type RatchetBaseline,
} from "./static-ratchets.mts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const SCRIPT_PATH = path.join(REPO_ROOT, "scripts/static-ratchets.mts");

function makeTree(t: TestContext, files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "awai-fs-ratchets-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return dir;
}

function initBaseline(root: string): RatchetBaseline {
  const upd = computeUpdatedBaseline(scanRepository({ root }), null, { init: true });
  assert.equal(upd.ok, true, upd.errors.join("\n"));
  return upd.baseline!;
}

const fakeToken = () => "ghp" + "_" + "Q9w8E7r6T5y4U3i2O1p0Z9x8";
const fakePem = () =>
  `-----BEGIN RSA ${"PRI"}VATE KEY-----\n${"MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7MhgHcTx6sE2u"}\n-----END RSA ${"PRI"}VATE KEY-----\n`;
const fakeHome = () => "/" + "Use" + "rs/" + "alice/project";
const fakePrivateIp = () => ["10", "42", "3", "7"].join(".");
const fakeEmail = () => `alice${"@"}corp.internal`;
const broadWord = () => "fi" + "nd";
const grepWord = () => "gr" + "ep";
const hermesPkg = () => "her" + "mes-runtime";

test("exports exact 7 canonical ratchet IDs and fail-closed authority invariants", () => {
  assert.deepEqual(
    [...RATCHET_IDS],
    [
      "ratchet-zero-sh-mjs",
      "ratchet-no-broad-find-grep-du",
      "ratchet-adr-0093-secrets-pii",
      "ratchet-sync-io-and-polling",
      "ratchet-max-file-lines",
      "ratchet-unapproved-runtime-dep",
      "ratchet-unmeasured-not-zero",
    ],
  );
  assert.deepEqual(AUTHORITY_INVARIANTS, {
    proposalOnly: true,
    grantsAuthority: false,
    dataEqualsAuthority: false,
  });
});

test("ratchet-zero-sh-mjs promotes to hard-deny at zero and blocks new .sh/.mjs files", (t) => {
  const dir = makeTree(t, { "scripts/ok.mts": "export const ok = true;\n" });
  const base = initBaseline(dir);
  assert.equal(base.ratchets["ratchet-zero-sh-mjs"].count, 0);

  const clean = evaluateRatchets(scanRepository({ root: dir }), base);
  assert.equal(clean.ok, true);
  assert.equal(clean.results[0]!.promotionState, "hard-deny");

  writeFileSync(path.join(dir, "scripts/legacy.sh"), "#!/bin/sh\n");
  writeFileSync(path.join(dir, "scripts/legacy.mjs"), "export const bad = 1;\n");
  const bad = evaluateRatchets(scanRepository({ root: dir }), base);
  assert.equal(bad.ok, false);
  const r = bad.results.find((x) => x.id === "ratchet-zero-sh-mjs")!;
  assert.equal(r.ok, false);
  assert.equal(r.delta, 2);
});

test("ratchet-no-broad-find-grep-du blocks standalone invocations in .mts and .awai/ci.json while allowing comments and git grep", (t) => {
  const dir = makeTree(t, {
    "scripts/clean.mts": `// ${broadWord()} . -name x\nconst ok = "git ${grepWord()} foo";\n`,
    ".awai/ci.json": JSON.stringify({
      jobs: [{ id: "host", steps: [{ id: "search", run: `git ${grepWord()} -n foo` }] }],
    }),
  });
  const base = initBaseline(dir);
  assert.equal(base.ratchets["ratchet-no-broad-find-grep-du"].count, 0);
  assert.equal(evaluateRatchets(scanRepository({ root: dir }), base).ok, true);

  writeFileSync(path.join(dir, "scripts/bad.mts"), `spawnSync("${broadWord()}", ["."]);\n`);
  const badTs = evaluateRatchets(scanRepository({ root: dir }), base);
  assert.equal(badTs.ok, false);
  assert.equal(badTs.results.find((x) => x.id === "ratchet-no-broad-find-grep-du")!.ok, false);

  rmSync(path.join(dir, "scripts/bad.mts"));
  writeFileSync(
    path.join(dir, ".awai/ci.json"),
    JSON.stringify({ jobs: [{ id: "host", steps: [{ id: "bad", run: `${broadWord()} . -type f` }] }] }),
  );
  const badCi = evaluateRatchets(scanRepository({ root: dir }), base);
  assert.equal(badCi.ok, false);
  assert.equal(badCi.results.find((x) => x.id === "ratchet-no-broad-find-grep-du")!.ok, false);
});

test("ratchet-adr-0093-secrets-pii hard-denies real secrets and blocks legacy PII/path/IP/email increases", (t) => {
  const dir = makeTree(t, { "docs/note.md": `Legacy path ${fakeHome()}\n` });
  const base = initBaseline(dir);
  assert.equal(base.ratchets["ratchet-adr-0093-secrets-pii"].legacyCount, 1);
  assert.equal(evaluateRatchets(scanRepository({ root: dir }), base).ok, true);

  // Real token hard-denied even with --allow-raise
  writeFileSync(path.join(dir, "docs/token.md"), `token=${fakeToken()}\n`);
  const badTok = evaluateRatchets(scanRepository({ root: dir }), base);
  assert.equal(badTok.ok, false);
  assert.equal(badTok.results.find((x) => x.id === "ratchet-adr-0093-secrets-pii")!.ok, false);
  const refuseTok = computeUpdatedBaseline(scanRepository({ root: dir }), base, {
    allowRaise: true,
    reason: "attempt secret baseline",
  });
  assert.equal(refuseTok.ok, false);
  assert.match(refuseTok.errors.join("\n"), /ADR_0093_SECRET_FORBIDDEN/);

  // Real PEM hard-denied
  rmSync(path.join(dir, "docs/token.md"));
  writeFileSync(path.join(dir, "docs/key.pem"), fakePem());
  assert.equal(evaluateRatchets(scanRepository({ root: dir }), base).ok, false);

  // Legacy PII/email/private IP growth fails
  rmSync(path.join(dir, "docs/key.pem"));
  writeFileSync(path.join(dir, "docs/contact.md"), `${fakeEmail()} ${fakePrivateIp()}\n`);
  const badPii = evaluateRatchets(scanRepository({ root: dir }), base);
  assert.equal(badPii.ok, false);
  assert.equal(badPii.results.find((x) => x.id === "ratchet-adr-0093-secrets-pii")!.ok, false);
});

test("ratchet-sync-io-and-polling tracks src/host/native/osdk and excludes scripts/ and tests", (t) => {
  const dir = makeTree(t, {
    "scripts/helper.mts": 'import fs from "node:fs";\nfs.readFileSync("a");\n',
    "host/app.test.mts": 'import fs from "node:fs";\nfs.readFileSync("a");\n',
    "src/runtime.mts": "export const value = 1;\n",
  });
  const base = initBaseline(dir);
  assert.equal(base.ratchets["ratchet-sync-io-and-polling"].count, 0);

  writeFileSync(path.join(dir, "host/runtime.mts"), 'import fs from "node:fs";\nfs.readFileSync("x");\nsetInterval(() => {}, 1000);\n');
  const bad = evaluateRatchets(scanRepository({ root: dir }), base);
  assert.equal(bad.ok, false);
  const r = bad.results.find((x) => x.id === "ratchet-sync-io-and-polling")!;
  assert.equal(r.current, 2);
});

test("ratchet-max-file-lines pins existing oversized files monotonically and rejects new files over 800 lines", (t) => {
  const dir = makeTree(t, {
    "src/big.ts": `${Array.from({ length: 805 }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`,
    "src/small.ts": "export const ok = true;\n",
  });
  const base = initBaseline(dir);
  assert.equal(base.ratchets["ratchet-max-file-lines"].count, 1);
  assert.equal(base.ratchets["ratchet-max-file-lines"].pinnedFiles["src/big.ts"], 805);
  assert.equal(evaluateRatchets(scanRepository({ root: dir }), base).ok, true);

  // Grow pinned file by 1 line -> fail
  writeFileSync(path.join(dir, "src/big.ts"), `${Array.from({ length: 806 }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`);
  assert.equal(evaluateRatchets(scanRepository({ root: dir }), base).ok, false);

  // Restore pinned file, add new 801-line file -> fail
  writeFileSync(path.join(dir, "src/big.ts"), `${Array.from({ length: 805 }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`);
  writeFileSync(path.join(dir, "src/new-big.ts"), `${Array.from({ length: 801 }, (_, i) => `export const n${i} = ${i};`).join("\n")}\n`);
  assert.equal(evaluateRatchets(scanRepository({ root: dir }), base).ok, false);
});

test("ratchet-unapproved-runtime-dep blocks unapproved deps and hard-denies hermes* even with --allow-raise", (t) => {
  const dir = makeTree(t, {
    "package.json": JSON.stringify({ name: "demo", dependencies: { multiformats: "13.4.1" } }),
    "rust/Cargo.toml": '[package]\nname = "demo"\n[dependencies]\nsha2 = "0.10"\n',
  });
  const base = initBaseline(dir);
  assert.equal(evaluateRatchets(scanRepository({ root: dir }), base).ok, true);

  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "demo", dependencies: { multiformats: "13.4.1", lodash: "4.17.21" } }));
  const unapproved = evaluateRatchets(scanRepository({ root: dir }), base);
  assert.equal(unapproved.ok, false);
  assert.equal(unapproved.results.find((x) => x.id === "ratchet-unapproved-runtime-dep")!.ok, false);

  // Hermes hard-denied even with --allow-raise
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "demo", dependencies: { multiformats: "13.4.1", [hermesPkg()]: "1.0.0" } }));
  const refused = computeUpdatedBaseline(scanRepository({ root: dir }), base, {
    allowRaise: true,
    reason: "should never pass",
  });
  assert.equal(refused.ok, false);
  assert.match(refused.errors.join("\n"), /HERMES_FORBIDDEN/);
});

test("ratchet-unmeasured-not-zero catches coercion to 0 or pass", (t) => {
  const dir = makeTree(t, { "scripts/metrics.mts": 'export const wallClockMs = "unmeasured" as const;\n' });
  const base = initBaseline(dir);
  assert.equal(base.ratchets["ratchet-unmeasured-not-zero"].count, 0);

  writeFileSync(path.join(dir, "scripts/metrics.mts"), "export function f(changeFailureRate?: number | null) { return changeFailureRate ?? 0; }\n");
  const bad = evaluateRatchets(scanRepository({ root: dir }), base);
  assert.equal(bad.ok, false);
  assert.equal(bad.results.find((x) => x.id === "ratchet-unmeasured-not-zero")!.ok, false);
});

test("computeUpdatedBaseline enforces monotonicity, permits tightening, and supports authorized non-hard-denied raises", (t) => {
  const dir = makeTree(t, {
    "host/rt.mts": 'import fs from "node:fs";\nfs.readFileSync("a");\nfs.readFileSync("b");\n',
  });
  const initial = initBaseline(dir);
  assert.equal(initial.ratchets["ratchet-sync-io-and-polling"].count, 2);

  // Tighten down to 0 -> promotes to hard-deny
  writeFileSync(path.join(dir, "host/rt.mts"), "export const clean = true;\n");
  const tightened = computeUpdatedBaseline(scanRepository({ root: dir }), initial, {});
  assert.equal(tightened.ok, true);
  assert.equal(tightened.baseline!.ratchets["ratchet-sync-io-and-polling"].count, 0);
  const evalTight = evaluateRatchets(scanRepository({ root: dir }), tightened.baseline!);
  assert.equal(evalTight.results.find((x) => x.id === "ratchet-sync-io-and-polling")!.promotionState, "hard-deny");

  // Raise without --allow-raise fails
  writeFileSync(path.join(dir, "host/rt.mts"), 'import fs from "node:fs";\nfs.readFileSync("a");\n');
  const blocked = computeUpdatedBaseline(scanRepository({ root: dir }), tightened.baseline!, {});
  assert.equal(blocked.ok, false);
  assert.match(blocked.errors.join("\n"), /RAISE_REJECTED:ratchet-sync-io-and-polling/);

  // Raise with --allow-raise and --reason succeeds for non-hard-denied ratchet
  const raised = computeUpdatedBaseline(scanRepository({ root: dir }), tightened.baseline!, {
    allowRaise: true,
    reason: "temporary migration",
  });
  assert.equal(raised.ok, true);
  assert.equal(raised.baseline!.lastRaiseReason, "temporary migration");
});

test("CLI supports --help, --update-baseline --init, --check --json, and passes on awai-fs repo baseline", (t) => {
  const helpRes = spawnSync(process.execPath, [SCRIPT_PATH, "--help"], { encoding: "utf8" });
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /Usage:/);

  const dir = makeTree(t, { "scripts/a.mts": "export const a = 1;\n" });
  const basePath = path.join(dir, "contracts/ratchet-baseline.json");
  const initRes = spawnSync(process.execPath, [SCRIPT_PATH, "--update-baseline", "--init", "--root", dir, "--baseline", basePath, "--json"], {
    encoding: "utf8",
  });
  assert.equal(initRes.status, 0, initRes.stderr);
  assert.equal(existsSync(basePath), true);
  const written = JSON.parse(readFileSync(basePath, "utf8")) as RatchetBaseline;
  assert.equal(written.schema, BASELINE_SCHEMA);

  const checkTemp = spawnSync(process.execPath, [SCRIPT_PATH, "--check", "--root", dir, "--baseline", basePath, "--json"], {
    encoding: "utf8",
  });
  assert.equal(checkTemp.status, 0, checkTemp.stderr);
  assert.equal(JSON.parse(checkTemp.stdout).schema, RATCHET_SCHEMA);

  if (existsSync(path.join(REPO_ROOT, DEFAULT_BASELINE_REL))) {
    const repoRes = spawnSync(process.execPath, [SCRIPT_PATH, "--check", "--json"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    assert.equal(repoRes.status, 0, `${repoRes.stderr}\n${repoRes.stdout}`);
    const payload = JSON.parse(repoRes.stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.results.length, 7);
    assert.deepEqual(payload.authorityInvariants, AUTHORITY_INVARIANTS);
  }
});
