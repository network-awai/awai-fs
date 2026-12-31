#!/usr/bin/env node
/**
 * 7-Ratchet monotonic quality gate runner for network-awai/awai-fs
 * (AWAI-5019 / parent AWAI-4729 / Item #1753 / canonical §7.3).
 *
 * Pure Node built-ins only; zero external dependencies; works with or without `.git`
 * (supports CI `git archive` unpacks as well as local git checkouts).
 * Authority invariants: proposalOnly=true, grantsAuthority=false, dataEqualsAuthority=false.
 *
 * Usage:
 *   node scripts/static-ratchets.mts --check [--baseline PATH] [--root DIR] [--diff-base REF] [--json]
 *   node scripts/static-ratchets.mts --init-baseline [--baseline PATH] [--root DIR] [--json]
 *   node scripts/static-ratchets.mts --update-baseline [--init] [--allow-raise --reason "..."] [--baseline PATH] [--root DIR] [--json]
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const RATCHET_SCHEMA = "awai.static-ratchets.v1" as const;
export const BASELINE_SCHEMA = "awai.ratchet-baseline.v1" as const;
export const RATCHET_REPO = "network-awai/awai-fs" as const;
export const RATCHET_SCOPE = "codex:AWAI-5019" as const;
export const DEFAULT_BASELINE_REL = "contracts/ratchet-baseline.json" as const;
export const DEFAULT_MAX_FILE_LINES = 800;
const MAX_SCAN_BYTES = 4 * 1024 * 1024;

export const RATCHET_IDS = [
  "ratchet-zero-sh-mjs",
  "ratchet-no-broad-find-grep-du",
  "ratchet-adr-0093-secrets-pii",
  "ratchet-sync-io-and-polling",
  "ratchet-max-file-lines",
  "ratchet-unapproved-runtime-dep",
  "ratchet-unmeasured-not-zero",
] as const;

export type RatchetId = (typeof RATCHET_IDS)[number];
export type PromotionState = "ratchet" | "hard-deny";
export interface AuthorityInvariants { readonly proposalOnly: true; readonly grantsAuthority: false; readonly dataEqualsAuthority: false }
export const AUTHORITY_INVARIANTS: AuthorityInvariants = Object.freeze({ proposalOnly: true, grantsAuthority: false, dataEqualsAuthority: false });
export interface Violation { readonly file: string; readonly line?: number; readonly rule: string; readonly detail?: string }
export interface CountByFileScan { readonly count: number; readonly byFile: Record<string, number>; readonly violations: Violation[] }

export interface ScanReport {
  readonly root: string;
  readonly scannedFiles: number;
  readonly isGitRepo: boolean;
  readonly ratchets: {
    readonly "ratchet-zero-sh-mjs": { readonly count: number; readonly files: string[] };
    readonly "ratchet-no-broad-find-grep-du": CountByFileScan;
    readonly "ratchet-adr-0093-secrets-pii": {
      readonly secretCount: number; readonly secretViolations: Violation[];
      readonly addedCount: number; readonly addedViolations: Violation[];
      readonly legacyCount: number; readonly legacyByRule: Record<string, number>; readonly diffSource: string;
    };
    readonly "ratchet-sync-io-and-polling": CountByFileScan;
    readonly "ratchet-max-file-lines": { readonly threshold: number; readonly count: number; readonly pinnedFiles: Record<string, number> };
    readonly "ratchet-unapproved-runtime-dep": { readonly manifestCount: number; readonly allowlist: Record<string, string[]>; readonly hermesViolations: Violation[] };
    readonly "ratchet-unmeasured-not-zero": CountByFileScan;
  };
}

export interface RatchetBaselineRatchets {
  readonly "ratchet-zero-sh-mjs": { readonly count: number; readonly files: string[] };
  readonly "ratchet-no-broad-find-grep-du": { readonly count: number; readonly byFile: Record<string, number> };
  readonly "ratchet-adr-0093-secrets-pii": { readonly secretAllowed: 0; readonly addedAllowed: 0; readonly legacyCount: number; readonly legacyByRule: Record<string, number> };
  readonly "ratchet-sync-io-and-polling": { readonly count: number; readonly byFile: Record<string, number> };
  readonly "ratchet-max-file-lines": { readonly threshold: number; readonly count: number; readonly pinnedFiles: Record<string, number> };
  readonly "ratchet-unapproved-runtime-dep": { readonly forbiddenPatterns: string[]; readonly manifestCount: number; readonly allowlist: Record<string, string[]> };
  readonly "ratchet-unmeasured-not-zero": { readonly count: number; readonly byFile: Record<string, number> };
}

export interface RatchetBaseline {
  readonly schema: typeof BASELINE_SCHEMA; readonly repo: typeof RATCHET_REPO; readonly scope: typeof RATCHET_SCOPE;
  readonly authorityInvariants: AuthorityInvariants; readonly baselineDigest: string;
  readonly ratchets: RatchetBaselineRatchets; readonly lastRaiseReason?: string;
}

export interface RatchetResult {
  readonly id: RatchetId; readonly ok: boolean; readonly promotionState: PromotionState;
  readonly baseline: number; readonly current: number; readonly delta: number; readonly violations: Violation[];
}

export interface EvaluationReport {
  readonly schema: typeof RATCHET_SCHEMA; readonly repo: typeof RATCHET_REPO; readonly scope: typeof RATCHET_SCOPE;
  readonly ok: boolean; readonly authorityInvariants: AuthorityInvariants; readonly baselineDigest: string; readonly results: RatchetResult[];
}

export interface ScanOptions { readonly root: string; readonly diffBase?: string; readonly maxLines?: number }
export interface UpdateOptions { readonly init?: boolean; readonly allowRaise?: boolean; readonly reason?: string }

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP_DIRS = new Set([".git", ".awai-ci", "node_modules", ".pnpm-store", "dist", "target", ".agent-output", ".shadow-cljs", ".cache"]);
const BINARY_EXT_RE = /\.(?:png|webp|jpe?g|gif|ico|gz|tar|tgz|wasm|pdf|woff2?|ttf|otf|zip|bin|dmg|exe|so|dylib|a|o|jar|class|pack|idx)$/i;
const LOCKFILE_RE = /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|Cargo\.lock|MODULE\.bazel\.lock)$/;
const SOURCE_EXT_RE = /\.(?:ts|mts|tsx|js|mjs|clj|cljs|cljc|rs|py|lpy|sol|kotoba|swift)$/;
const RUNTIME_EXT_RE = /\.(?:ts|mts|tsx|js|mjs|cljs|cljc)$/;
const BROAD_CMD_NAMES = "fi" + "nd|d" + "u|e?gr" + "ep|fgr" + "ep";
const SHELL_BROAD_RE = new RegExp(`(?:^|[;&|(]\\s*|\\$\\(\\s*)(?:${BROAD_CMD_NAMES})(?=\\s|$|[;&|)\`"'])`);
const EXEC_ARG_BROAD_RE = new RegExp(`\\b(?:execFile|execFileSync|spawn|spawnSync)\\s*\\(\\s*["'\`](?:${BROAD_CMD_NAMES})["'\`]`);
const EXEC_SHELL_CALL_RE = /\b(?:exec|execSync|spawn|spawnSync)\s*\(\s*(["'`])((?:\\.|(?!\1).)*)\1/;
const SYNC_IO_RE = /\b(?:readFileSync|writeFileSync|appendFileSync|readdirSync|statSync|lstatSync|existsSync|mkdirSync|rmSync|unlinkSync|copyFileSync|execSync|execFileSync|spawnSync)\s*\(/;
const POLLING_RE = /\bsetInterval\s*\(|\bwhile\s*\(\s*true\s*\)[^\n]*\b(?:sleep|setTimeout)\b/;
const UNMEASURED_NAMES = "(?:changeFailureRate|changeFailRate|crashRate|recoveryTime|leadTime|medianTimeToMerge|coveragePct|reworkRate|failureRate|wallClockMs|unmeasured)";
const UNMEASURED_COERCE_RE = new RegExp(`\\b${UNMEASURED_NAMES}\\b[^;\\n]{0,40}(?:\\?\\?|\\|\\|)\\s*(?:0\\b|["']pass["'])`);
const UNMEASURED_TERNARY_RE = /(?:===\s*["'](?:unmeasured|unknown)["']\s*\?\s*(?:0\b|["']pass["'])|!==\s*["'](?:unmeasured|unknown)["']\s*\?[^:\n]+:\s*(?:0\b|["']pass["']))/;
const UNMEASURED_NUM_TYPE_RE = /\b(?:changeFailureRate|crashRate)\s*:\s*number\b/;
const HERMES_RE = /\bhermes(?:[-_./]|$)/i;

// Built dynamically so this file never triggers its own ADR-0093 rules.
const SECRET_HARD_RULES: ReadonlyArray<{ readonly rule: string; readonly re: RegExp }> = [
  { rule: "pem-private-key", re: new RegExp("-----BEGIN (?:[A-Z0-9]+ )*" + "PRI" + "VATE KEY(?: BLOCK)?-----(?:\\s|\\\\r|\\\\n|[\"'`+,])*(?:[A-Za-z-]+: [^\\n]*\\s+)*[A-Za-z0-9+/=]{40}") },
  { rule: "age-secret-key", re: new RegExp("AGE-SECRET" + "-KEY-(?:PQ-)?1[0-9A-Z]{50}") },
  { rule: "api-token", re: new RegExp("\\b(?:" + ["gh[pousr]_", "github_pat_", "sk-(?:proj-|live-|ant-|test-)", "lin_api_", "AK" + "IA"].join("|") + ")[A-Za-z0-9_-]{16,}") },
  { rule: "bearer-token", re: new RegExp("\\bBea" + "rer\\s+(?!\\$|\\{|\\<|REDACTED|EXAMPLE|DUMMY|TEST|TOKEN|YOUR_|PLACEHOLDER)[A-Za-z0-9._~+/=-]{20,}", "i") },
];
const SYNTHETIC_TOKEN_RE = /(?:1234567890123456|0{16,}|A{16,}|x{16,})/i;
const PII_PATH_IP_RULES: ReadonlyArray<{ readonly rule: string; readonly re: RegExp; readonly publishedOnly?: boolean }> = [
  { rule: "local-home-path", re: new RegExp("\\/(?:" + "Use" + "rs|ho" + "me)\\/[A-Za-z0-9._-]+") },
  { rule: "private-ipv4", re: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3})\b/ },
  { rule: "loopback-ipv4-in-published", re: /\b127\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/, publishedOnly: true },
  { rule: "email-literal", re: /\b[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)\b|localhost\b|users\.noreply\.github\.com\b|invalid\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
];

const toPosix = (p: string): string => p.replaceAll("\\", "/");
const sortRecord = <T,>(rec: Record<string, T>): Record<string, T> => Object.fromEntries(Object.keys(rec).sort().map((k) => [k, rec[k]!]));
const isCommentLine = (line: string): boolean => { const t = line.trim(); return t.startsWith("//") || t.startsWith("*") || t.startsWith("/*") || t.startsWith("#"); };
const isPublishedPath = (rel: string): boolean => rel.startsWith("public/") || rel.startsWith("docs/evidence/") || rel.startsWith("contracts/");
const isSelfFile = (rel: string): boolean => rel === "scripts/static-ratchets.mts" || rel === "scripts/static-ratchets.test.mts";
const isTestPath = (rel: string): boolean =>
  /(?:^|\/)(?:tests?|__tests__|fixtures?|testdata)\//.test(rel) ||
  /(?:\.|_)test\.(?:m?ts|tsx|js|cljc|cljs|py|rs)$/.test(rel) || basename(rel) === "testkit.mts";

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function computeBaselineDigest(ratchets: RatchetBaselineRatchets): string {
  return createHash("sha256").update(stableStringify(ratchets)).digest("hex");
}

function safeRealpath(p: string): string {
  try { return realpathSync(p); } catch { return resolve(p); }
}

function checkIsGitRepo(root: string): boolean {
  try {
    const out = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return safeRealpath(out) === safeRealpath(root);
  } catch { return false; }
}

function walkDir(root: string, dir = root, out: string[] = []): string[] {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) walkDir(root, join(dir, entry.name), out); }
    else if (entry.isFile()) out.push(toPosix(relative(root, join(dir, entry.name))));
  }
  return out;
}

function gitRun(root: string, args: string[], maxBuffer = 64 * 1024 * 1024): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer, stdio: ["ignore", "pipe", "pipe"] });
}

function listFiles(root: string, isGitRepo: boolean): string[] {
  if (!isGitRepo) return [...new Set(walkDir(root))].sort();
  const raw = `${gitRun(root, ["ls-files", "-z"])}\0${gitRun(root, ["ls-files", "--others", "--exclude-standard", "-z"])}`;
  const files = new Set<string>();
  for (const rel of raw.split("\0")) {
    if (!rel) continue;
    const norm = toPosix(rel);
    if (norm.split("/").some((seg) => SKIP_DIRS.has(seg))) continue;
    const full = join(root, norm);
    if (!existsSync(full)) continue;
    try { if (statSync(full).isFile()) files.add(norm); } catch { /* ignore transient */ }
  }
  return [...files].sort();
}

function readUtf8Safe(fullPath: string): string | null {
  try {
    if (statSync(fullPath).size > MAX_SCAN_BYTES) return null;
    const buf = readFileSync(fullPath);
    return buf.subarray(0, 8192).includes(0) ? null : buf.toString("utf8");
  } catch { return null; }
}

function addHit(byFile: Record<string, number>, violations: Violation[], file: string, line: number, rule: string): void {
  byFile[file] = (byFile[file] ?? 0) + 1;
  violations.push({ file, line, rule });
}

function finalizeCounts(byFile: Record<string, number>, violations: Violation[]): CountByFileScan {
  const sorted = sortRecord(byFile);
  return { count: Object.values(sorted).reduce((a, b) => a + b, 0), byFile: sorted, violations };
}

const isBroadShellCmd = (cmd: string): boolean => !/\bgit\s+(?:e?gr|fgr)ep\b/.test(cmd) && SHELL_BROAD_RE.test(cmd);

function scanZeroShMjs(files: readonly string[]): { count: number; files: string[] } {
  const matched = files.filter((rel) => /\.(?:sh|mjs)$/.test(rel)).sort();
  return { count: matched.length, files: matched };
}

function scanBroadInFile(rel: string, text: string, mode: "ts" | "workflow", byFile: Record<string, number>, violations: Violation[]): void {
  const lines = text.split(/\r?\n/);
  if (mode === "workflow") {
    let inRun = false; let runIndent = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!; const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const indent = line.length - line.trimStart().length;
      if (inRun) {
        if (indent > runIndent) { if (isBroadShellCmd(trimmed)) addHit(byFile, violations, rel, i + 1, "workflow-run-broad-cmd"); continue; }
        inRun = false;
      }
      const m = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(line);
      if (!m) continue;
      const rhs = m[2]!.trim();
      if (/^[|>][+-]?$/.test(rhs)) { inRun = true; runIndent = m[1]!.length; }
      else if (isBroadShellCmd(rhs.replace(/^["']|["']$/g, ""))) addHit(byFile, violations, rel, i + 1, "workflow-run-broad-cmd");
    }
    return;
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (isCommentLine(line) || line.includes("ratchet-allow:")) continue;
    if (EXEC_ARG_BROAD_RE.test(line)) addHit(byFile, violations, rel, i + 1, "ts-exec-arg-broad-cmd");
    else {
      const call = EXEC_SHELL_CALL_RE.exec(line);
      if (call && isBroadShellCmd(call[2] ?? "")) addHit(byFile, violations, rel, i + 1, "ts-exec-shell-broad-cmd");
    }
  }
}

function scanBroadFindGrepDu(root: string, files: readonly string[]): CountByFileScan {
  const byFile: Record<string, number> = {}; const violations: Violation[] = [];
  for (const rel of files) {
    if (isSelfFile(rel) || isTestPath(rel)) continue;
    if (/^(?:scripts|host|native|osdk|src|bench)\/.*\.(?:mts|ts|tsx)$/.test(rel)) {
      const text = readUtf8Safe(join(root, rel));
      if (text) scanBroadInFile(rel, text, "ts", byFile, violations);
    } else if (/^\.github\/workflows\/.*\.ya?ml$/.test(rel)) {
      const text = readUtf8Safe(join(root, rel));
      if (text) scanBroadInFile(rel, text, "workflow", byFile, violations);
    } else if (rel === ".awai/ci.json") {
      const text = readUtf8Safe(join(root, rel));
      if (!text) continue;
      try {
        const parsed = JSON.parse(text) as { jobs?: Array<{ install?: string[]; steps?: Array<{ run?: string }> }> };
        for (const job of parsed.jobs ?? []) {
          for (const cmd of [...(job.install ?? []), ...(job.steps ?? []).map((s) => s.run ?? "")]) {
            if (isBroadShellCmd(cmd)) addHit(byFile, violations, rel, 1, "ci-json-broad-cmd");
          }
        }
      } catch { /* ignore invalid JSON */ }
    } else if (rel === ".tatara/pipeline.edn") {
      const text = readUtf8Safe(join(root, rel));
      if (!text) continue;
      const re = new RegExp(`\\[\\s*"(?:${BROAD_CMD_NAMES})"`, "g");
      for (const m of text.matchAll(re)) addHit(byFile, violations, rel, text.slice(0, m.index ?? 0).split(/\r?\n/).length, "tatara-step-broad-cmd");
    }
  }
  return finalizeCounts(byFile, violations);
}

function scanSecretsInText(rel: string, text: string, out: Violation[]): void {
  for (const { rule, re } of SECRET_HARD_RULES) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    for (const m of text.matchAll(g)) {
      if (rule === "api-token" && SYNTHETIC_TOKEN_RE.test(m[0])) continue;
      out.push({ file: rel, line: text.slice(0, m.index ?? 0).split(/\r?\n/).length, rule });
    }
  }
}

function scanPiiLine(rel: string, line: string, lineNo: number, out: Violation[]): void {
  const pub = isPublishedPath(rel);
  for (const { rule, re, publishedOnly } of PII_PATH_IP_RULES) {
    if ((!publishedOnly || pub) && re.test(line)) out.push({ file: rel, line: lineNo, rule });
  }
}

function parseUnifiedAddedLines(diffText: string): Array<{ file: string; line: number; text: string }> {
  const added: Array<{ file: string; line: number; text: string }> = [];
  let file = ""; let lineNo = 0;
  for (const raw of diffText.split(/\r?\n/)) {
    if (raw.startsWith("diff --git ")) { file = ""; lineNo = 0; }
    else if (raw.startsWith("+++ b/")) file = toPosix(raw.slice(6));
    else if (raw.startsWith("+++ /dev/null")) file = "";
    else {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (hunk) lineNo = Number(hunk[1]);
      else if (file && !BINARY_EXT_RE.test(file) && !LOCKFILE_RE.test(file) && raw.startsWith("+") && !raw.startsWith("+++")) {
        added.push({ file, line: lineNo, text: raw.slice(1) });
        lineNo += 1;
      }
    }
  }
  return added;
}

function scanAdr0093(root: string, files: readonly string[], isGitRepo: boolean, diffBase?: string) {
  const secretViolations: Violation[] = []; const legacyByRule: Record<string, number> = {}; let legacyCount = 0;
  for (const rel of files) {
    if (isSelfFile(rel) || BINARY_EXT_RE.test(rel) || LOCKFILE_RE.test(rel)) continue;
    const text = readUtf8Safe(join(root, rel));
    if (!text) continue;
    scanSecretsInText(rel, text, secretViolations);
    const piiHits: Violation[] = [];
    text.split(/\r?\n/).forEach((line, i) => scanPiiLine(rel, line, i + 1, piiHits));
    for (const h of piiHits) { legacyByRule[h.rule] = (legacyByRule[h.rule] ?? 0) + 1; legacyCount += 1; }
  }
  const addedViolations: Violation[] = []; let diffSource = "none";
  if (isGitRepo) {
    const diffs: string[] = [];
    if (diffBase) {
      try { diffs.push(gitRun(root, ["diff", "--unified=0", "--no-color", `${diffBase}...HEAD`])); diffSource = `${diffBase}...HEAD+worktree`; }
      catch { diffSource = `diff-base-unavailable:${diffBase}`; }
    } else diffSource = "HEAD+untracked";
    try { diffs.push(gitRun(root, ["diff", "--unified=0", "--no-color", "HEAD"])); } catch { /* unborn HEAD */ }
    const seen = new Set<string>(); const addedByFile = new Map<string, string[]>();
    for (const chunk of diffs) {
      for (const e of parseUnifiedAddedLines(chunk)) {
        if (isSelfFile(e.file)) continue;
        const key = `${e.file}:${e.line}:${e.text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        scanPiiLine(e.file, e.text, e.line, addedViolations);
        const bucket = addedByFile.get(e.file) ?? []; bucket.push(e.text); addedByFile.set(e.file, bucket);
      }
    }
    for (const [file, lines] of addedByFile) scanSecretsInText(file, lines.join("\n"), addedViolations);
    try {
      for (const rel of gitRun(root, ["ls-files", "--others", "--exclude-standard", "-z"], 16 * 1024 * 1024).split("\0")) {
        const norm = toPosix(rel);
        if (!norm || isSelfFile(norm) || BINARY_EXT_RE.test(norm) || LOCKFILE_RE.test(norm) || norm.split("/").some((s) => SKIP_DIRS.has(s))) continue;
        const text = readUtf8Safe(join(root, norm));
        if (!text) continue;
        scanSecretsInText(norm, text, addedViolations);
        text.split(/\r?\n/).forEach((line, i) => scanPiiLine(norm, line, i + 1, addedViolations));
      }
    } catch { /* ignore untracked errors */ }
  }
  return { secretCount: secretViolations.length, secretViolations, addedCount: addedViolations.length, addedViolations, legacyCount, legacyByRule: sortRecord(legacyByRule), diffSource };
}

function scanSyncIoAndPolling(root: string, files: readonly string[]): CountByFileScan {
  const byFile: Record<string, number> = {}; const violations: Violation[] = [];
  for (const rel of files) {
    if (!/^(?:src|host|native|osdk)\//.test(rel) || rel.startsWith("osdk/sdk/dist/") || !RUNTIME_EXT_RE.test(rel) || isTestPath(rel)) continue;
    const text = readUtf8Safe(join(root, rel));
    if (!text) continue;
    text.split(/\r?\n/).forEach((line, i) => {
      if (isCommentLine(line) || line.includes("ratchet-allow:")) return;
      if (SYNC_IO_RE.test(line)) addHit(byFile, violations, rel, i + 1, "sync-io");
      if (POLLING_RE.test(line)) addHit(byFile, violations, rel, i + 1, "polling-timer");
    });
  }
  return finalizeCounts(byFile, violations);
}

function scanMaxFileLines(root: string, files: readonly string[], threshold: number) {
  const pinned: Record<string, number> = {};
  for (const rel of files) {
    if (!SOURCE_EXT_RE.test(rel) || LOCKFILE_RE.test(rel) || rel.startsWith("docs/evidence/") || rel.startsWith("test/corpus/") || rel.startsWith("osdk/sdk/dist/")) continue;
    const text = readUtf8Safe(join(root, rel));
    if (!text) continue;
    const lines = text.length === 0 ? 0 : text.replace(/\r?\n$/, "").split(/\r?\n/).length;
    if (lines > threshold) pinned[rel] = lines;
  }
  const sorted = sortRecord(pinned);
  return { threshold, count: Object.keys(sorted).length, pinnedFiles: sorted };
}

function extractCargoDeps(text: string): string[] {
  const deps = new Set<string>(); let inDeps = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const sec = /^\[([^\]]+)\]$/.exec(line);
    if (sec) {
      const name = sec[1]!.trim();
      const sub = /^(?:target\.[^.]+\.)?dependencies\.([A-Za-z0-9_-]+)$/.exec(name);
      if (sub) { deps.add(sub[1]!); inDeps = false; } else inDeps = /^(?:target\.[^.]+\.)?dependencies$/.test(name);
      continue;
    }
    const kv = inDeps ? /^([A-Za-z0-9_-]+)\s*=/.exec(line) : null;
    if (kv) deps.add(kv[1]!);
  }
  return [...deps].sort();
}

function extractDepsEdn(text: string): string[] {
  const stripped = text.replace(/;.*$/gm, "");
  const depsPos = stripped.indexOf(":deps");
  const start = stripped.indexOf("{", Math.max(0, depsPos));
  if (depsPos < 0 || start < 0) return [];
  let depth = 0; let end = -1;
  for (let i = start; i < stripped.length; i++) {
    if (stripped[i] === "{") depth += 1;
    else if (stripped[i] === "}" && --depth === 0) { end = i; break; }
  }
  if (end < 0) return [];
  const out = new Set<string>(); let nested = 0;
  for (const token of stripped.slice(start + 1, end).matchAll(/\{|\}|[^\s{}]+/g)) {
    const t = token[0];
    if (t === "{") nested += 1;
    else if (t === "}") nested = Math.max(0, nested - 1);
    else if (nested === 0 && /^[A-Za-z][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/.test(t)) out.add(t);
  }
  return [...out].sort();
}

function scanHermesLines(rel: string, text: string, commentRe: RegExp, out: Violation[]): void {
  text.split(/\r?\n/).forEach((line, i) => { if (HERMES_RE.test(line.replace(commentRe, ""))) out.push({ file: rel, line: i + 1, rule: "hermes-forbidden" }); });
}

function scanRuntimeDeps(root: string, files: readonly string[]) {
  const allowlist: Record<string, string[]> = {}; const hermesViolations: Violation[] = []; let manifestCount = 0;
  for (const rel of files) {
    const base = basename(rel);
    if (!["package.json", "Cargo.toml", "deps.edn", "MODULE.bazel"].includes(base)) continue;
    const text = readUtf8Safe(join(root, rel));
    if (!text) continue;
    manifestCount += 1;
    let deps: string[] = [];
    if (base === "package.json") {
      try {
        const pkg = JSON.parse(text) as Record<string, unknown>; const rt = new Set<string>();
        for (const s of ["dependencies", "optionalDependencies", "peerDependencies"]) {
          const obj = pkg[s]; if (obj && typeof obj === "object") Object.keys(obj as object).forEach((k) => rt.add(k));
        }
        deps = [...rt].sort();
        for (const s of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "bundledDependencies", "bundleDependencies"]) {
          const v = pkg[s];
          const names = Array.isArray(v) ? v : v && typeof v === "object" ? Object.keys(v) : [];
          for (const n of names) if (typeof n === "string" && HERMES_RE.test(n)) hermesViolations.push({ file: rel, rule: "hermes-forbidden", detail: n });
        }
      } catch { continue; }
    } else if (base === "Cargo.toml") { deps = extractCargoDeps(text); scanHermesLines(rel, text, /#.*$/, hermesViolations); }
    else if (base === "deps.edn") { deps = extractDepsEdn(text); scanHermesLines(rel, text, /;.*$/, hermesViolations); }
    else { deps = [...new Set([...text.matchAll(/bazel_dep\s*\([^)]*\bname\s*=\s*"([^"]+)"/g)].map((m) => m[1]!))].sort(); scanHermesLines(rel, text, /#.*$/, hermesViolations); }
    if (deps.length > 0) allowlist[rel] = deps;
  }
  return { manifestCount, allowlist: sortRecord(allowlist), hermesViolations };
}

function scanUnmeasuredNotZero(root: string, files: readonly string[]): CountByFileScan {
  const byFile: Record<string, number> = {}; const violations: Violation[] = [];
  for (const rel of files) {
    if (isSelfFile(rel) || isTestPath(rel) || !/^(?:scripts|host|native|osdk|src)\/.*\.m?ts$/.test(rel)) continue;
    const text = readUtf8Safe(join(root, rel));
    if (!text) continue;
    text.split(/\r?\n/).forEach((line, i) => {
      if (isCommentLine(line) || line.includes("ratchet-allow-zero-init")) return;
      if (UNMEASURED_COERCE_RE.test(line)) addHit(byFile, violations, rel, i + 1, "unmeasured-coerced-to-zero-or-pass");
      else if (UNMEASURED_TERNARY_RE.test(line)) addHit(byFile, violations, rel, i + 1, "unmeasured-ternary-zero-or-pass");
      else if (UNMEASURED_NUM_TYPE_RE.test(line) && !/["'](?:unmeasured|unknown)["']/.test(line)) addHit(byFile, violations, rel, i + 1, "unmeasured-forced-number-type");
    });
  }
  return finalizeCounts(byFile, violations);
}

export function scanRepository(options: ScanOptions): ScanReport {
  const root = resolve(options.root); const isGitRepo = checkIsGitRepo(root); const files = listFiles(root, isGitRepo);
  return {
    root, scannedFiles: files.length, isGitRepo,
    ratchets: {
      "ratchet-zero-sh-mjs": scanZeroShMjs(files),
      "ratchet-no-broad-find-grep-du": scanBroadFindGrepDu(root, files),
      "ratchet-adr-0093-secrets-pii": scanAdr0093(root, files, isGitRepo, options.diffBase),
      "ratchet-sync-io-and-polling": scanSyncIoAndPolling(root, files),
      "ratchet-max-file-lines": scanMaxFileLines(root, files, options.maxLines ?? DEFAULT_MAX_FILE_LINES),
      "ratchet-unapproved-runtime-dep": scanRuntimeDeps(root, files),
      "ratchet-unmeasured-not-zero": scanUnmeasuredNotZero(root, files),
    },
  };
}

function evalCountByFile(id: RatchetId, cur: CountByFileScan, base: { readonly count: number; readonly byFile: Record<string, number> }): RatchetResult {
  const violations: Violation[] = Object.entries(cur.byFile)
    .filter(([file, count]) => count > (base.byFile[file] ?? 0))
    .map(([file, count]) => ({ file, rule: "count-increased", detail: `${base.byFile[file] ?? 0} -> ${count}` }));
  return { id, ok: cur.count <= base.count && violations.length === 0, promotionState: base.count === 0 ? "hard-deny" : "ratchet", baseline: base.count, current: cur.count, delta: cur.count - base.count, violations };
}

export function evaluateRatchets(scan: ScanReport, baseline: RatchetBaseline): EvaluationReport {
  const r = scan.ratchets; const b = baseline.ratchets;
  const shBaseSet = new Set(b["ratchet-zero-sh-mjs"].files);
  const shNew = r["ratchet-zero-sh-mjs"].files.filter((f) => !shBaseSet.has(f)).map((file) => ({ file, rule: "new-sh-or-mjs" }));
  const adrCur = r["ratchet-adr-0093-secrets-pii"]; const adrBase = b["ratchet-adr-0093-secrets-pii"];
  const adrRuleIncreases: Violation[] = [];
  for (const [rule, count] of Object.entries(adrCur.legacyByRule)) {
    const allowed = adrBase.legacyByRule[rule] ?? 0;
    if (count > allowed) adrRuleIncreases.push({ file: "(repo)", rule: `legacy-rule-increased:${rule}`, detail: `${allowed} -> ${count}` });
  }
  if (adrCur.legacyCount > adrBase.legacyCount) adrRuleIncreases.push({ file: "(repo)", rule: "legacy-count-increased", detail: `${adrBase.legacyCount} -> ${adrCur.legacyCount}` });
  const mlCur = r["ratchet-max-file-lines"]; const mlBase = b["ratchet-max-file-lines"];
  const mlViolations: Violation[] = Object.entries(mlCur.pinnedFiles)
    .filter(([file, lines]) => lines > (mlBase.pinnedFiles[file] ?? mlBase.threshold))
    .map(([file, lines]) => ({ file, rule: "max-file-lines-exceeded", detail: `${mlBase.pinnedFiles[file] ?? mlBase.threshold} -> ${lines}` }));
  const depCur = r["ratchet-unapproved-runtime-dep"]; const depBase = b["ratchet-unapproved-runtime-dep"];
  const depViolations: Violation[] = [...depCur.hermesViolations];
  for (const [manifest, deps] of Object.entries(depCur.allowlist)) {
    const allowed = new Set(depBase.allowlist[manifest] ?? []);
    for (const dep of deps) if (!allowed.has(dep)) depViolations.push({ file: manifest, rule: "unapproved-runtime-dep", detail: dep });
  }
  const curDepCount = Object.values(depCur.allowlist).reduce((a, d) => a + d.length, 0);
  const baseDepCount = Object.values(depBase.allowlist).reduce((a, d) => a + d.length, 0);

  const results: RatchetResult[] = [
    { id: "ratchet-zero-sh-mjs", ok: r["ratchet-zero-sh-mjs"].count <= b["ratchet-zero-sh-mjs"].count && shNew.length === 0, promotionState: b["ratchet-zero-sh-mjs"].count === 0 ? "hard-deny" : "ratchet", baseline: b["ratchet-zero-sh-mjs"].count, current: r["ratchet-zero-sh-mjs"].count, delta: r["ratchet-zero-sh-mjs"].count - b["ratchet-zero-sh-mjs"].count, violations: shNew },
    evalCountByFile("ratchet-no-broad-find-grep-du", r["ratchet-no-broad-find-grep-du"], b["ratchet-no-broad-find-grep-du"]),
    { id: "ratchet-adr-0093-secrets-pii", ok: adrCur.secretCount === 0 && adrCur.addedCount === 0 && adrRuleIncreases.length === 0, promotionState: "hard-deny", baseline: adrBase.legacyCount, current: adrCur.legacyCount + adrCur.secretCount + adrCur.addedCount, delta: adrCur.secretCount > 0 || adrCur.addedCount > 0 ? adrCur.secretCount + adrCur.addedCount : adrCur.legacyCount - adrBase.legacyCount, violations: [...adrCur.secretViolations, ...adrCur.addedViolations, ...adrRuleIncreases] },
    evalCountByFile("ratchet-sync-io-and-polling", r["ratchet-sync-io-and-polling"], b["ratchet-sync-io-and-polling"]),
    { id: "ratchet-max-file-lines", ok: mlViolations.length === 0, promotionState: mlBase.count === 0 ? "hard-deny" : "ratchet", baseline: mlBase.count, current: mlCur.count, delta: mlCur.count - mlBase.count, violations: mlViolations },
    { id: "ratchet-unapproved-runtime-dep", ok: depViolations.length === 0, promotionState: "hard-deny", baseline: baseDepCount, current: curDepCount, delta: curDepCount - baseDepCount, violations: depViolations },
    evalCountByFile("ratchet-unmeasured-not-zero", r["ratchet-unmeasured-not-zero"], b["ratchet-unmeasured-not-zero"]),
  ];
  return { schema: RATCHET_SCHEMA, repo: RATCHET_REPO, scope: RATCHET_SCOPE, ok: results.every((x) => x.ok), authorityInvariants: AUTHORITY_INVARIANTS, baselineDigest: baseline.baselineDigest, results };
}

function buildBaseline(scan: ScanReport, reason?: string): RatchetBaseline {
  const r = scan.ratchets;
  const ratchets: RatchetBaselineRatchets = {
    "ratchet-zero-sh-mjs": { count: r["ratchet-zero-sh-mjs"].count, files: r["ratchet-zero-sh-mjs"].files },
    "ratchet-no-broad-find-grep-du": { count: r["ratchet-no-broad-find-grep-du"].count, byFile: r["ratchet-no-broad-find-grep-du"].byFile },
    "ratchet-adr-0093-secrets-pii": { secretAllowed: 0, addedAllowed: 0, legacyCount: r["ratchet-adr-0093-secrets-pii"].legacyCount, legacyByRule: r["ratchet-adr-0093-secrets-pii"].legacyByRule },
    "ratchet-sync-io-and-polling": { count: r["ratchet-sync-io-and-polling"].count, byFile: r["ratchet-sync-io-and-polling"].byFile },
    "ratchet-max-file-lines": r["ratchet-max-file-lines"],
    "ratchet-unapproved-runtime-dep": { forbiddenPatterns: ["hermes"], manifestCount: r["ratchet-unapproved-runtime-dep"].manifestCount, allowlist: r["ratchet-unapproved-runtime-dep"].allowlist },
    "ratchet-unmeasured-not-zero": { count: r["ratchet-unmeasured-not-zero"].count, byFile: r["ratchet-unmeasured-not-zero"].byFile },
  };
  return { schema: BASELINE_SCHEMA, repo: RATCHET_REPO, scope: RATCHET_SCOPE, authorityInvariants: AUTHORITY_INVARIANTS, baselineDigest: computeBaselineDigest(ratchets), ratchets, ...(reason ? { lastRaiseReason: reason } : {}) };
}

export function computeUpdatedBaseline(scan: ScanReport, existing: RatchetBaseline | null, options: UpdateOptions): { ok: boolean; baseline?: RatchetBaseline; errors: string[] } {
  const errors: string[] = [];
  if (scan.ratchets["ratchet-unapproved-runtime-dep"].hermesViolations.length > 0) errors.push("HERMES_FORBIDDEN: hermes* dependency cannot be baselined even with --allow-raise");
  if (scan.ratchets["ratchet-adr-0093-secrets-pii"].secretCount > 0) errors.push("ADR_0093_SECRET_FORBIDDEN: real secret/key cannot be baselined even with --allow-raise");
  if (scan.ratchets["ratchet-adr-0093-secrets-pii"].addedCount > 0) errors.push("ADR_0093_ADDED_SECRET_OR_PII_FORBIDDEN: newly added secret/PII lines cannot be baselined");
  if (!existing) {
    if (!options.init) errors.push("MISSING_BASELINE: pass --init-baseline (or --update-baseline --init) to initialize");
    return errors.length > 0 ? { ok: false, errors } : { ok: true, baseline: buildBaseline(scan), errors: [] };
  }
  const failing = evaluateRatchets(scan, existing).results.filter((res) => !res.ok);
  const allowRaise = Boolean(options.allowRaise && options.reason && options.reason.trim().length > 0);
  if (failing.length > 0 && !allowRaise) {
    for (const res of failing) errors.push(`RAISE_REJECTED:${res.id}: baseline cannot increase without --allow-raise --reason "..."`);
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, baseline: buildBaseline(scan, failing.length > 0 ? options.reason!.trim() : undefined), errors: [] };
}

function usage(): string {
  return [
    "Usage: node scripts/static-ratchets.mts [--check|--init-baseline|--update-baseline] [options]",
    "  --check | --init-baseline | --update-baseline | --init | --allow-raise | --reason <text>",
    "  --baseline <path> | --root <dir> | --diff-base <ref> | --max-lines <n> | --json | --help",
  ].join("\n");
}

function formatText(report: EvaluationReport): string {
  const lines = [`static-ratchets (${report.repo}): ${report.ok ? "PASS" : "FAIL"} (${report.results.length} ratchets)`];
  for (const r of report.results) {
    lines.push(`  [${r.ok ? "OK" : "FAIL"}] ${r.id} (${r.promotionState}) base=${r.baseline} cur=${r.current} delta=${r.delta > 0 ? `+${r.delta}` : r.delta}`);
    for (const v of r.violations.slice(0, 10)) lines.push(`         - ${v.line !== undefined ? `${v.file}:${v.line}` : v.file} [${v.rule}]${v.detail ? ` ${v.detail}` : ""}`);
    if (r.violations.length > 10) lines.push(`         ... and ${r.violations.length - 10} more`);
  }
  return lines.join("\n");
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  let root = DEFAULT_ROOT; let baselinePath: string | undefined; let diffBase = process.env.RATCHET_DIFF_BASE || undefined;
  let maxLines = DEFAULT_MAX_FILE_LINES; let mode: "check" | "update" | "init" = "check";
  let initFlag = false; let json = false; let allowRaise = false; let reason: string | undefined;
  try {
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!;
      if (a === "-h" || a === "--help") { console.log(usage()); return 0; }
      else if (a === "--check") mode = "check";
      else if (a === "--update-baseline") mode = "update";
      else if (a === "--init-baseline") { mode = "init"; initFlag = true; }
      else if (a === "--init") initFlag = true;
      else if (a === "--json") json = true;
      else if (a === "--allow-raise") allowRaise = true;
      else if (a === "--root") { const n = argv[++i]; if (!n) throw new Error("--root requires a directory path"); root = resolve(n); }
      else if (a === "--baseline") { const n = argv[++i]; if (!n) throw new Error("--baseline requires a file path"); baselinePath = n; }
      else if (a === "--diff-base") { const n = argv[++i]; if (!n) throw new Error("--diff-base requires a git ref"); diffBase = n; }
      else if (a === "--reason") { const n = argv[++i]; if (!n) throw new Error("--reason requires text"); reason = n; }
      else if (a === "--max-lines") { const n = argv[++i]; const p = Number(n); if (!n || !Number.isInteger(p) || p < 1) throw new Error("--max-lines requires a positive integer"); maxLines = p; }
      else throw new Error(`Unknown argument: ${a}`);
    }
  } catch (err) {
    console.error(`scripts/static-ratchets.mts: ${(err as Error).message}`); console.error(usage()); return 2;
  }
  const resolvedBaseline = baselinePath ? resolve(baselinePath) : join(root, DEFAULT_BASELINE_REL);
  const scan = scanRepository({ root, ...(diffBase !== undefined ? { diffBase } : {}), maxLines });
  if (mode === "init" || mode === "update") {
    const existing = existsSync(resolvedBaseline) ? (JSON.parse(readFileSync(resolvedBaseline, "utf8")) as RatchetBaseline) : null;
    const upd = computeUpdatedBaseline(scan, existing, { init: initFlag, allowRaise, ...(reason !== undefined ? { reason } : {}) });
    if (!upd.ok || !upd.baseline) {
      if (json) console.log(JSON.stringify({ ok: false, errors: upd.errors }, null, 2));
      else for (const e of upd.errors) console.error(`ERROR: ${e}`);
      return 1;
    }
    mkdirSync(dirname(resolvedBaseline), { recursive: true });
    writeFileSync(resolvedBaseline, `${JSON.stringify(upd.baseline, null, 2)}\n`);
    const report = evaluateRatchets(scan, upd.baseline);
    console.log(json ? JSON.stringify({ ...report, baselinePath: resolvedBaseline }, null, 2) : formatText(report));
    return report.ok ? 0 : 1;
  }
  if (!existsSync(resolvedBaseline)) { console.error(`ERROR: Baseline missing at ${resolvedBaseline}. Run with --init-baseline.`); return 1; }
  const report = evaluateRatchets(scan, JSON.parse(readFileSync(resolvedBaseline, "utf8")) as RatchetBaseline);
  console.log(json ? JSON.stringify(report, null, 2) : formatText(report));
  return report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exit(main());
}
