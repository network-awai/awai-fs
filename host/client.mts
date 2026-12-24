// Client side of the Drive host. It never opens a volume and never imports volume.mts.
import { createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { cidOf, HostError, isRequestId, matchesCid, sha256Hex, transcript, verifyEd25519, type Cid, type ErrorCode, type Json } from "./canon.mts";
import { control, data, FrameReader } from "./wire.mts";

export interface Credential { readonly handle: string; readonly secret: string; readonly lineage: string; readonly instance: string; /** Pinned at install; a change needs the person. */ readonly hostKey: string }
export type CommitStatus = { readonly state: "committed"; readonly generation: number; readonly seq: number } | { readonly state: "failed"; readonly code: ErrorCode } | { readonly state: "unknown" };

/** Request ids this client has ever used, kept across restarts so that none is used twice. */
export class RequestIds {
  readonly #file: string;
  readonly #used: Set<string>;
  readonly #random: () => Buffer;
  constructor(file: string, random: () => Buffer = () => randomBytes(32)) {
    this.#file = file; this.#random = random;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    this.#used = new Set(fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(isRequestId) : []);
  }
  next(): string {
    for (let i = 0; i < 8; i++) {
      const id = this.#random().toString("hex");
      if (!isRequestId(id) || this.#used.has(id)) continue;
      const fd = fs.openSync(this.#file, "a", 0o600);
      try { fs.writeSync(fd, `${id}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      this.#used.add(id);
      return id;
    }
    throw new HostError("internal-error", "the random source keeps repeating");
  }
}

export class DriveHostClient {
  readonly #socket: net.Socket;
  readonly #reader: FrameReader;
  #tail: Promise<unknown> = Promise.resolve();
  private constructor(socket: net.Socket, reader: FrameReader) { this.#socket = socket; this.#reader = reader; }

  /** Verifies the host against the pinned key before it proves anything about itself. */
  static async connect(endpoint: string, credential: Credential): Promise<DriveHostClient> {
    const socket = net.connect(endpoint);
    await new Promise<void>((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
    socket.on("error", () => socket.destroy());
    const reader = new FrameReader(socket);
    const nonce = randomBytes(32).toString("hex");
    socket.write(control({ schemaVersion: 1, handle: credential.handle, nonce }));
    const host = await reader.json<{ nonce?: string; hostKey?: string; signature?: string; status?: string; body?: { code: ErrorCode; message: string } }>();
    if (!host) throw new HostError("unauthorized", "the endpoint closed the connection");
    if (host.status === "error") throw new HostError(host.body!.code, host.body!.message);
    const said = transcript(credential.lineage, credential.instance, credential.handle, nonce, String(host.nonce));
    if (host.hostKey !== credential.hostKey || !verifyEd25519(credential.hostKey, said, String(host.signature))) {
      socket.destroy();
      throw new HostError("unauthorized", "this endpoint is not the pinned host");
    }
    socket.write(control({ proof: createHmac("sha256", Buffer.from(credential.secret, "hex")).update(said).digest("hex") }));
    const welcome = await reader.json<{ status: string; body: { code: ErrorCode; message: string } }>();
    if (welcome?.status !== "ok") { socket.destroy(); throw new HostError(welcome?.body.code ?? "unauthorized", welcome?.body.message ?? "refused"); }
    return new DriveHostClient(socket, reader);
  }
  close(): void { this.#socket.destroy(); }

  call(op: string, body: Record<string, Json>, options: { requestId?: string; bytes?: Uint8Array; schemaVersion?: number } = {}): Promise<{ body: Json; bytes?: Buffer }> {
    const run = async () => {
      this.#socket.write(control({ schemaVersion: options.schemaVersion ?? 1, op, requestId: options.requestId, body: options.bytes ? { ...body, dataHandle: { stream: 1 } } : body }));
      if (options.bytes) this.#socket.write(data(1, options.bytes));
      const response = await this.#reader.json<{ status: string; body: Json }>();
      if (!response) throw new Error("transport: the host is not running");
      if (response.status !== "ok") { const e = response.body as { code: ErrorCode; message: string }; throw new HostError(e.code, e.message); }
      const stream = (response.body as { stream?: number } | null)?.stream;
      return stream === undefined ? { body: response.body } : { body: response.body, bytes: (await this.#reader.stream(stream, 1 << 20)).bytes };
    };
    const next = this.#tail.then(run, run);
    this.#tail = next.catch(() => undefined);
    return next;
  }
  put(requestId: string, label: string, bytes: Uint8Array, codec: 0x55 | 0x71 = 0x55): Promise<{ body: Json }> {
    return this.call("put", { path: label, size: bytes.length, cid: cidOf(bytes, codec), sha256: sha256Hex(bytes), e2eePolicy: "client-sealed" }, { requestId, bytes });
  }
  async get(cid: Cid): Promise<Buffer> {
    const { bytes } = await this.call("get", { cid });
    if (!bytes || !matchesCid(cid, bytes)) throw new HostError("cid-mismatch", "the host returned other bytes");
    return bytes;
  }
  async commitStatus(requestId: string): Promise<CommitStatus> { return (await this.call("get-commit-status", { requestId })).body as unknown as CommitStatus; }
  async volumeStatus(): Promise<{ state: string; grade: string; reason: string; profile: string }> { return (await this.call("get-volume-status", {})).body as never; }
}
