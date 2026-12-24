// Client side of the volume commits of the yataverse gateway (AWAI-4130; server: AWAI-4133,
// app-itonami-yataverse docs/volume-commits.md).
//
// It does two things: it never sends a commit whose base is older than the newest one, and it
// remembers the newest commit it has seen, so that a server which later shows an older or another
// history is refused. Without that memory (a new device, a deleted file) it can tell nothing about
// the server, and says so: `trust` is "first-use".
import { createHash, createPrivateKey, sign as signBytes } from "node:crypto";
import path from "node:path";
import { isCid, sha256Hex, verifyEd25519, type Cid } from "./canon.mts";
import { readIfPresent, replaceFile } from "./durable.mts";

export interface Commit {
  readonly v: 1; readonly volume: string; readonly epoch: number; readonly baseEpoch: number;
  /** Digest of the commit before this one; null for the first. */
  readonly base: string | null;
  readonly root: string; readonly key: string; readonly sig: string;
}
export interface Seen { readonly epoch: number; readonly digest: string }
/** What a device has applied. Epoch 0 is a volume without commits. */
export type Base = Seen | { readonly epoch: 0; readonly digest: null };

const REASONS = {
  "base-epoch-stale": { ja: "この変更より新しい内容があります。新しい内容を取り込んでから、もう一度保存してください。", en: "There is newer content than the one you changed. Get the newer content, then save again." },
  "rolled-back": { ja: "サーバが、この端末で前に見た内容より古い内容を返しました。同期を止めました。", en: "The server returned older content than this device has already seen. Sync has stopped." },
  "history-split": { ja: "サーバの履歴が、この端末で前に見た履歴とつながりません。同期を止めました。", en: "The server's history does not continue the one this device has seen. Sync has stopped." },
  "commit-not-valid": { ja: "サーバの応答を確かめられません。同期を止めました。", en: "The server's answer could not be verified. Sync has stopped." },
  "in-progress": { ja: "ほかの端末が保存しています。少し待って、もう一度保存してください。", en: "Another device is saving. Wait a moment, then save again." },
  unavailable: { ja: "サーバに保存できたか分かりません。変更はこの端末にあります。もう一度保存してください。", en: "It is not known whether the server saved this. Your change is on this device. Save again." },
  "pin-unreadable": { ja: "前に見た内容の記録が壊れています。同期を止めました。", en: "The record of what this device has seen is damaged. Sync has stopped." },
} as const;
export type SyncRefusal = keyof typeof REASONS;
/** One sentence for the person. The screen shows this, not the code. */
export const refusalText = (code: SyncRefusal, language: "ja" | "en"): string => REASONS[code][language];

export class SyncError extends Error {
  readonly code: SyncRefusal;
  readonly headEpoch: number | undefined;
  constructor(code: SyncRefusal, detail: string, headEpoch?: number) { super(`${code}: ${detail}`); this.code = code; this.headEpoch = headEpoch; }
}

export const commitText = (c: Omit<Commit, "sig">): string =>
  ["awai-volume-commit/v1", c.volume, c.epoch, c.baseEpoch, c.base ?? "-", c.root, c.key].join("\n");
export const commitDigest = (c: Omit<Commit, "sig">): string => sha256Hex(commitText(c));
const volumeOf = (publicKeyHex: string): string => createHash("sha256").update(Buffer.from(publicKeyHex, "hex")).digest("hex");

/** The text form (base32, prefix b) that the gateway reads. */
export function cidText(cid: Cid): string {
  if (!isCid(cid)) throw new TypeError("not a CID");
  let bits = "";
  for (const byte of Buffer.from(cid, "hex")) bits += byte.toString(2).padStart(8, "0");
  return `b${(bits.match(/.{1,5}/g) ?? []).map((five) => "abcdefghijklmnopqrstuvwxyz234567"[parseInt(five.padEnd(5, "0"), 2)]).join("")}`;
}

export interface Signer { readonly key: string; sign(text: string): string }
export function signerFromSeed(seed: Uint8Array, publicKeyHex: string): Signer {
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
  return { key: publicKeyHex, sign: (text) => signBytes(null, Buffer.from(text), key).toString("hex") };
}
export function makeCommit(signer: Signer, base: Base, root: Cid): Commit {
  const body = { v: 1 as const, volume: volumeOf(signer.key), epoch: base.epoch + 1, baseEpoch: base.epoch, base: base.digest, root: cidText(root), key: signer.key };
  return { ...body, sig: signer.sign(commitText(body)) };
}

/** The newest commit this device has seen, one file per volume. It only moves forward. */
export class SeenRecord {
  readonly #file: string;
  constructor(dir: string, volume: string) { this.#file = path.join(dir, `seen-${volume}.json`); }
  read(): Seen | undefined {
    const bytes = readIfPresent(this.#file);
    if (!bytes) return undefined;
    try {
      const seen = JSON.parse(bytes.toString("utf8")) as Seen;
      if (Number.isSafeInteger(seen.epoch) && seen.epoch > 0 && /^[0-9a-f]{64}$/.test(seen.digest)) return { epoch: seen.epoch, digest: seen.digest };
    } catch { /* reported below: a damaged record is not a missing one */ }
    throw new SyncError("pin-unreadable", path.basename(this.#file));
  }
  raise(to: Seen): void {
    const now = this.read();
    if (now && now.epoch >= to.epoch) return;
    replaceFile(this.#file, Buffer.from(JSON.stringify({ epoch: to.epoch, digest: to.digest })));
  }
}

export interface Look {
  readonly head: Base; readonly root: string | null;
  /** "continues": the head follows what this device saw before. "first-use": nothing to compare with. */
  readonly trust: "continues" | "first-use";
}
const MAX_ANSWER = 16_384;
/** Commits checked in one look. A device further behind keeps its progress and looks again. */
export const MAX_STEPS = 512;

export class CommitChain {
  readonly #url: string; readonly #signer: Signer; readonly #seen: SeenRecord; readonly #fetch: typeof fetch; readonly #timeoutMs: number;
  readonly volume: string;
  constructor(gateway: string, signer: Signer, seenDir: string, options: { fetch?: typeof fetch; timeoutMs?: number } = {}) {
    this.volume = volumeOf(signer.key); this.#signer = signer; this.#seen = new SeenRecord(seenDir, this.volume);
    this.#url = `${gateway.replace(/\/$/, "")}/awai-drive/v1/volumes/${this.volume}/commits`;
    this.#fetch = options.fetch ?? fetch; this.#timeoutMs = options.timeoutMs ?? 30_000;
  }

  async #ask(url: string, body?: string): Promise<{ status: number; json: Record<string, unknown> }> {
    try {
      const response = await this.#fetch(url, { redirect: "error", signal: AbortSignal.timeout(this.#timeoutMs), ...(body === undefined ? {} : { method: "POST", body }) });
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > MAX_ANSWER) throw new Error("the answer is too large");
      const json: unknown = JSON.parse(bytes.toString("utf8"));
      return { status: response.status, json: typeof json === "object" && json !== null ? json as Record<string, unknown> : {} };
    } catch (e) { throw new SyncError("unavailable", (e as Error).message); }
  }
  /** The commit in an answer, checked against the volume's own key and not against what the server says. */
  #checked(json: Record<string, unknown>, epoch?: number): Commit {
    const c = json.commit as Commit | undefined;
    const good = c && c.v === 1 && c.volume === this.volume && c.key === this.#signer.key && Number.isSafeInteger(c.epoch) && c.epoch > 0
      && c.baseEpoch === c.epoch - 1 && (c.epoch === 1 ? c.base === null : typeof c.base === "string") && typeof c.root === "string"
      && (epoch === undefined || c.epoch === epoch) && typeof c.sig === "string" && verifyEd25519(c.key, commitText(c), c.sig);
    if (!good) throw new SyncError("commit-not-valid", `commit ${epoch ?? "head"}`);
    return c;
  }

  /** Reads the newest commit and compares it with what this device has seen. */
  async look(): Promise<Look> {
    const pin = this.#seen.read();
    const answer = await this.#ask(`${this.#url}/head`);
    if (answer.status === 404 && answer.json.error === "commit-not-found") {
      if (pin) throw new SyncError("rolled-back", `seen ${pin.epoch}, the server has none`, 0);
      return { head: { epoch: 0, digest: null }, root: null, trust: "first-use" };
    }
    if (answer.status !== 200) throw new SyncError("unavailable", `${answer.status} ${String(answer.json.error ?? "")}`);
    const head = this.#checked(answer.json);
    const seen: Seen = { epoch: head.epoch, digest: commitDigest(head) };
    if (pin) {
      if (seen.epoch < pin.epoch) throw new SyncError("rolled-back", `seen ${pin.epoch}, the server shows ${seen.epoch}`, seen.epoch);
      if (seen.epoch === pin.epoch && seen.digest !== pin.digest) throw new SyncError("history-split", `another commit ${pin.epoch}`, seen.epoch);
      let last: Seen = pin;
      for (let epoch = pin.epoch + 1; epoch <= seen.epoch; epoch++) {
        if (epoch - pin.epoch > MAX_STEPS) { this.#seen.raise(last); throw new SyncError("unavailable", `checked up to ${last.epoch} of ${seen.epoch}`, seen.epoch); }
        let next = head;
        if (epoch < seen.epoch) {
          const step = await this.#ask(`${this.#url}/${epoch}`);
          if (step.status !== 200) throw new SyncError("unavailable", `commit ${epoch}: ${step.status}`, seen.epoch);
          next = this.#checked(step.json, epoch);
        }
        if (next.base !== last.digest) throw new SyncError("history-split", `commit ${epoch} does not follow ${last.epoch}`, seen.epoch);
        last = { epoch, digest: commitDigest(next) };
      }
    }
    this.#seen.raise(seen);
    return { head: seen, root: head.root, trust: pin ? "continues" : "first-use" };
  }

  /**
   * Adds one commit on `base`. When a newer commit exists nothing is sent and nothing is rebased: the
   * caller has to bring the newer content to the person first. Calling it again after a lost answer
   * is safe, because the same base and root make the same commit.
   */
  async push(base: Base, root: Cid): Promise<Seen> {
    const commit = makeCommit(this.#signer, base, root);
    const mine: Seen = { epoch: commit.epoch, digest: commitDigest(commit) };
    const { head } = await this.look();
    if (head.digest === mine.digest) return mine;
    if (base.epoch < head.epoch) throw new SyncError("base-epoch-stale", `base ${base.epoch}, newest ${head.epoch}`, head.epoch);
    if (base.epoch > head.epoch) throw new SyncError("rolled-back", `base ${base.epoch}, the server shows ${head.epoch}`, head.epoch);
    if (base.digest !== head.digest) throw new SyncError("history-split", `another commit ${base.epoch}`, head.epoch);
    const answer = await this.#ask(this.#url, JSON.stringify(commit));
    if (answer.status === 200 || answer.status === 201) {
      if (commitDigest(this.#checked(answer.json, commit.epoch)) !== mine.digest) throw new SyncError("commit-not-valid", "the server stored another commit");
      this.#seen.raise(mine);
      return mine;
    }
    const error = String(answer.json.error ?? answer.status);
    if (answer.status === 409 && error === "base-epoch-stale") throw new SyncError("base-epoch-stale", "another device was first", Number(answer.json.headEpoch));
    if (answer.status === 409 && error === "commit-in-progress") throw new SyncError("in-progress", error);
    if (answer.status === 409 && error === "base-epoch-unknown") throw new SyncError("rolled-back", error);
    if (answer.status === 409 && error === "base-mismatch") throw new SyncError("history-split", error);
    throw new SyncError("unavailable", error);
  }
}
