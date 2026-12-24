// The single host of one (lineage, instance), on a local socket (drive-host-ipc.md §2 to §4).
import { createHmac, createPrivateKey, createPublicKey, randomBytes, sign, timingSafeEqual, type KeyObject } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { cidSetDigest, HostError, isCid, isId16, MAX_BLOCK_BYTES, sha256Hex, transcript, type Cid, type Json } from "./canon.mts";
import type { ControlRecord, StoredResult } from "./control.mts";
import { ProcessLock } from "./durable.mts";
import { SCHEMA_VERSION, type ClosureBody, type DriveService, type PutBody } from "./service.mts";
import type { SignedPolicy } from "./retention.mts";
import { control as controlFrame, data, FrameReader } from "./wire.mts";

export const CLOSURE_CHUNK_CIDS = 16_384;
const HANDSHAKE_MS = 5_000;
const MAX_DEADLINE_MS = 60_000;

export interface Request { readonly schemaVersion: number; readonly op: string; readonly requestId?: string; readonly deadlineMs?: number; readonly body?: Record<string, Json> }

/** Both ids are in the name, so a clone gets its own host and the same volume cannot get two. */
export function endpointPath(runtimeDir: string, lineage: string, instance: string): string {
  if (!isId16(lineage) || !isId16(instance)) throw new HostError("internal-error", "bad volume identity");
  const short = (hex: string) => Buffer.from(hex, "hex").toString("base64url");
  const name = `host-${short(lineage)}-${short(instance)}`;
  if (process.platform === "win32") return `\\\\.\\pipe\\awai-drive-${name}`;
  const file = path.join(runtimeDir, `${name}.sock`);
  if (Buffer.byteLength(file) > 103) throw new HostError("internal-error", "the runtime directory path is too long for a local socket");
  return file;
}

export function hostKey(control: ControlRecord): { sign: KeyObject; publicHex: string } {
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), control.secret("host-key")]), format: "der", type: "pkcs8" });
  return { sign: key, publicHex: (createPublicKey(key).export({ format: "der", type: "spki" }) as Buffer).subarray(-32).toString("hex") };
}

export interface HostHandle { readonly role: "host"; readonly endpoint: string; readonly service: DriveService; close(): Promise<void> }
export interface ClientRole { readonly role: "client"; readonly endpoint: string }

/** Wins the election for this volume and serves it, or reports where the running host listens. */
export async function startHost(options: { runtimeDir: string; lineage: string; instance: string; open: () => DriveService }): Promise<HostHandle | ClientRole> {
  const { runtimeDir, lineage, instance } = options;
  fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(runtimeDir, 0o700);
  const endpoint = endpointPath(runtimeDir, lineage, instance);
  const lock = ProcessLock.tryAcquire(path.join(runtimeDir, `${path.basename(endpoint)}.lock`));
  if (!lock) return { role: "client", endpoint };
  let service: DriveService;
  try { service = options.open(); } catch (e) { lock.release(); throw e; }
  const key = hostKey(service.control);
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => sockets.delete(socket));
    void serve(socket, service, key, lineage, instance).finally(() => socket.end());
  });
  if (process.platform !== "win32") fs.rmSync(endpoint, { force: true }); // safe: the lock is ours
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(endpoint, resolve); });
  if (process.platform !== "win32") fs.chmodSync(endpoint, 0o600);
  return {
    role: "host", endpoint, service,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      service.volume.close();
      lock.release();
    },
  };
}

async function serve(socket: net.Socket, service: DriveService, key: { sign: KeyObject; publicHex: string }, lineage: string, instance: string): Promise<void> {
  const reader = new FrameReader(socket);
  const fail = (e: unknown, requestId: string | null = null) => {
    const error = e instanceof HostError ? e : new HostError("internal-error", "unexpected failure");
    if (!socket.destroyed) socket.write(controlFrame({ schemaVersion: SCHEMA_VERSION, requestId, status: "error", body: { code: error.code, message: error.reason } }));
  };
  const timer = setTimeout(() => socket.destroy(), HANDSHAKE_MS);
  let clientId: string;
  try {
    const hello = await reader.json<{ schemaVersion: number; handle: string; nonce: string }>();
    if (!hello) return;
    if (hello.schemaVersion !== SCHEMA_VERSION) throw new HostError("version-unsupported", `this host speaks version ${SCHEMA_VERSION}`);
    const nonce = randomBytes(32).toString("hex");
    const said = transcript(lineage, instance, String(hello.handle), String(hello.nonce), nonce);
    socket.write(controlFrame({ schemaVersion: SCHEMA_VERSION, nonce, hostKey: key.publicHex, signature: sign(null, Buffer.from(said), key.sign).toString("hex") }));
    const answer = await reader.json<{ proof: string }>();
    if (!answer) return;
    // The same work for unknown handles, so the answer does not tell which handles exist.
    const secret = service.control.clientSecret(String(hello.handle));
    const expected = createHmac("sha256", secret ?? randomBytes(32)).update(said).digest();
    const given = Buffer.from(String(answer.proof), "hex");
    if (!secret || given.length !== 32 || !timingSafeEqual(expected, given)) {
      service.control.audit({ client: "", op: "connect", target: sha256Hex(String(hello.handle)).slice(0, 16), requestId: "", allowed: false, reason: "unauthorized" });
      throw new HostError("unauthorized", "the peer could not be authenticated");
    }
    clientId = String(hello.handle);
    socket.write(controlFrame({ schemaVersion: SCHEMA_VERSION, status: "ok", body: { clientId } }));
  } catch (e) { fail(e); return; } finally { clearTimeout(timer); }

  // One request at a time per connection keeps the order of a client's requests.
  for (;;) {
    let requestId: string | null = null;
    try {
      const request = await reader.json<Request>();
      if (!request) return;
      requestId = typeof request.requestId === "string" ? request.requestId : null;
      if (request.schemaVersion !== SCHEMA_VERSION) throw new HostError("version-unsupported", `this host speaks version ${SCHEMA_VERSION}`);
      const body = request.body ?? {};
      const deadline = setTimeout(() => socket.destroy(), Math.min(request.deadlineMs || MAX_DEADLINE_MS, MAX_DEADLINE_MS));
      let result: { body: Json; bytes?: Buffer };
      try { result = await dispatch(service, clientId, request.op, requestId ?? "", body, reader); } finally { clearTimeout(deadline); }
      if (result.bytes) {
        socket.write(controlFrame({ schemaVersion: SCHEMA_VERSION, requestId, status: "ok", body: { size: result.bytes.length, stream: 1 } }));
        socket.write(data(1, result.bytes));
      } else socket.write(controlFrame({ schemaVersion: SCHEMA_VERSION, requestId, status: "ok", body: result.body }));
    } catch (e) {
      fail(e, requestId);
      // After a framing error the stream position is lost.
      if (!(e instanceof HostError) || (e.code === "too-large" && e.reason.startsWith("frame")) || e.reason.includes("stream") || e.reason.includes("control message")) return;
    }
  }
}

function answer(result: StoredResult): { body: Json } {
  if (result.state === "failed") throw new HostError(result.code, result.reason);
  if (result.state === "unknown") throw new HostError("commit-unknown", "the result cannot be determined; read the data back before sending it again");
  return { body: { ...(result.body as { [k: string]: Json }), commit: { ...result.commit } } };
}

/** Bytes are announced by a handle and sent as data frames. Without one, nothing would ever arrive. */
function streamId(handle: Json | undefined): number {
  const id = (handle as { stream?: number } | null | undefined)?.stream;
  if (!Number.isInteger(id)) throw new HostError("unauthorized", "bytes travel only through a data handle");
  return id!;
}

async function dispatch(service: DriveService, clientId: string, op: string, requestId: string, body: Record<string, Json>, reader: FrameReader): Promise<{ body: Json; bytes?: Buffer }> {
  const cid = (): Cid => { if (!isCid(body.cid)) throw new HostError("cid-mismatch", "malformed CID"); return body.cid; };
  switch (op) {
    case "put": {
      const { bytes, overflow } = await reader.stream(streamId(body.dataHandle), MAX_BLOCK_BYTES);
      const received = overflow ? Buffer.alloc(0) : bytes;
      return answer(service.put(clientId, requestId, { ...(body as unknown as PutBody), size: overflow ? MAX_BLOCK_BYTES + 1 : (body.size as number) }, received));
    }
    case "get": return { body: null, bytes: service.get(clientId, cid()) };
    case "pin": case "unpin": return answer(service.pin(clientId, requestId, cid(), op === "pin"));
    case "evict": {
      if (body.stage !== "stage1" && body.stage !== "stage2") throw new HostError("eviction-refused", "unknown stage");
      return answer(service.evict(clientId, requestId, cid(), body.stage, {
        ...(body.policy ? { policy: body.policy as unknown as SignedPolicy } : {}), ...(typeof body.grant === "string" ? { grant: body.grant } : {}),
      }));
    }
    case "set-closure": {
      const { closure, dataHandle, chunkDigests, ...signed } = body as unknown as ClosureBody & { closure?: Cid[]; dataHandle?: { stream: number }; chunkDigests?: string[] };
      let cids = closure ?? [];
      if (signed.mode === "chunked") {
        const { bytes, overflow } = await reader.stream(streamId(dataHandle as unknown as Json), 36 * 1_000_000);
        if (overflow) throw new HostError("closure-too-large", "too many closure nodes");
        const all = bytes.toString("hex").match(/.{72}/g) ?? [];
        const chunks: Cid[][] = [];
        for (let i = 0; i < all.length; i += CLOSURE_CHUNK_CIDS) chunks.push(all.slice(i, i + CLOSURE_CHUNK_CIDS));
        if (bytes.length % 36 !== 0 || chunks.length !== signed.chunkCount || !Array.isArray(chunkDigests) || chunks.some((c, i) => cidSetDigest(c) !== chunkDigests[i])) throw new HostError("closure-digest-mismatch", "a chunk is missing or damaged");
        cids = all;
      }
      return answer(service.setClosure(clientId, requestId, signed, cids));
    }
    case "get-commit-status": {
      const r = service.commitStatus(clientId, String(body.requestId));
      return { body: r.state === "committed" ? { state: r.state, ...r.commit } : r.state === "failed" ? { state: r.state, code: r.code } : { state: r.state } };
    }
    case "get-volume-status": return { body: service.volume.status() as unknown as Json };
    case "inspect": return { body: service.volume.inspect(body.acceptInconsistent === true) as unknown as Json };
    default: throw new HostError("version-unsupported", "unknown operation");
  }
}
