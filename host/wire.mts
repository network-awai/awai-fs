// Frames on the local socket: u32 length | u8 kind | payload. Bytes never travel inside JSON.
import type { Socket } from "node:net";
import { HostError, MAX_CONTROL_BYTES } from "./canon.mts";

export const CONTROL = 0;
export const DATA = 1;
export const END = 2;
export const DATA_FRAME_BYTES = 65_536;
export interface Frame { readonly kind: number; readonly payload: Buffer }

export function encode(kind: number, payload: Uint8Array): Buffer {
  const head = Buffer.alloc(5);
  head.writeUInt32BE(payload.length + 1); head[4] = kind;
  return Buffer.concat([head, payload]);
}
export const control = (value: unknown): Buffer => encode(CONTROL, Buffer.from(JSON.stringify(value)));
export function data(stream: number, bytes: Uint8Array): Buffer {
  const id = Buffer.alloc(4); id.writeUInt32BE(stream);
  const out: Buffer[] = [];
  for (let at = 0; at < bytes.length; at += DATA_FRAME_BYTES) out.push(encode(DATA, Buffer.concat([id, bytes.subarray(at, at + DATA_FRAME_BYTES)])));
  out.push(encode(END, id));
  return Buffer.concat(out);
}

/** Pull-based, so a slow host slows the sender down instead of buffering. */
export class FrameReader {
  readonly #source: AsyncIterator<Buffer>;
  #buffer: Buffer = Buffer.alloc(0);
  constructor(socket: Socket) { this.#source = socket[Symbol.asyncIterator]() as AsyncIterator<Buffer>; }
  async #fill(n: number): Promise<boolean> {
    const parts = [this.#buffer];
    let have = this.#buffer.length;
    while (have < n) {
      const next = await this.#source.next();
      if (next.done) return false;
      parts.push(next.value); have += next.value.length;
    }
    this.#buffer = Buffer.concat(parts);
    return true;
  }
  async next(): Promise<Frame | undefined> {
    if (!(await this.#fill(5))) return undefined;
    const length = this.#buffer.readUInt32BE(0);
    const kind = this.#buffer[4]!;
    const limit = kind === CONTROL ? MAX_CONTROL_BYTES : DATA_FRAME_BYTES + 4;
    if (length < 1 || length - 1 > limit) throw new HostError("too-large", `frame of ${length - 1} bytes`);
    if (!(await this.#fill(4 + length))) return undefined;
    const payload = Buffer.from(this.#buffer.subarray(5, 4 + length));
    this.#buffer = this.#buffer.subarray(4 + length);
    return { kind, payload };
  }
  async json<T>(): Promise<T | undefined> {
    const frame = await this.next();
    if (!frame) return undefined;
    if (frame.kind !== CONTROL) throw new HostError("unauthorized", "expected a control message");
    try { return JSON.parse(frame.payload.toString("utf8")) as T; } catch { throw new HostError("unauthorized", "malformed control message"); }
  }
  /** The bytes of one stream. Reads past `max` to stay in step, but keeps nothing beyond it. */
  async stream(id: number, max: number): Promise<{ bytes: Buffer; overflow: boolean }> {
    const parts: Buffer[] = [];
    let size = 0;
    for (;;) {
      const frame = await this.next();
      if (!frame) throw new HostError("busy", "the connection ended inside a data stream");
      if (frame.kind === CONTROL || frame.payload.readUInt32BE(0) !== id) throw new HostError("unauthorized", "a frame of another stream");
      if (frame.kind === END) return { bytes: Buffer.concat(parts), overflow: size > max };
      size += frame.payload.length - 4;
      if (size <= max) parts.push(frame.payload.subarray(4)); else parts.length = 0;
    }
  }
}
