#!/usr/bin/env node
// Creates a volume, registers a client, runs the host. Prints paths and ids, never a secret.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { parseArgs } from "node:util";
import { HostError } from "./canon.mts";
import { DriveHostClient, type Credential } from "./client.mts";
import { ControlRecord } from "./control.mts";
import { endpointPath, hostKey, startHost } from "./server.mts";
import { DriveService } from "./service.mts";
import { Volume } from "./volume.mts";

const USAGE = `Usage: node host/cli.mts <create|register|serve|status> --meta DIR --pack DIR --control DIR --runtime DIR
  register: --product NAME --signer DIGEST --install ID --quota BYTES --credential FILE [--read-only] [--closure-signer HEX]
  serve:    --floor-meta BYTES --floor-pack BYTES [--detach]
  status:   --credential FILE`;

const { positionals: [command], values: v } = parseArgs({
  allowPositionals: true,
  options: {
    meta: { type: "string" }, pack: { type: "string" }, control: { type: "string" }, runtime: { type: "string" }, credential: { type: "string" },
    product: { type: "string" }, signer: { type: "string" }, install: { type: "string" }, quota: { type: "string" }, "closure-signer": { type: "string" },
    "read-only": { type: "boolean" }, "floor-meta": { type: "string" }, "floor-pack": { type: "string" }, detach: { type: "boolean" },
  },
});
const need = (name: keyof typeof v): string => { const x = v[name]; if (typeof x !== "string") throw new Error(`--${name} is required\n${USAGE}`); return x; };
const bytes = (name: keyof typeof v): number => { const n = Number(need(name)); if (!Number.isSafeInteger(n) || n < 0) throw new Error(`--${name} must be a number of bytes`); return n; };
const print = (value: unknown): void => { process.stdout.write(`${JSON.stringify(value)}\n`); };

async function main(): Promise<void> {
  if (command === "create") return print(Volume.create(need("meta"), need("pack"), "local-meta"));
  if (command === "status") {
    const credential = JSON.parse(fs.readFileSync(need("credential"), "utf8")) as Credential;
    const client = await DriveHostClient.connect(endpointPath(need("runtime"), credential.lineage, credential.instance), credential);
    print(await client.volumeStatus());
    return client.close();
  }
  const id = Volume.identify(need("meta"));
  const volumeDirs = [need("meta"), need("pack")];
  if (command === "register") {
    const control = new ControlRecord(need("control"), { volumeDirs });
    const signer = v["closure-signer"];
    const { id: handle, secret } = control.registerClient(need("product"), need("signer"), need("install"), { quota: bytes("quota"), view: v["read-only"] ? "read-only" : "read-write", ...(signer ? { closureSigner: signer } : {}) });
    const credential: Credential = { handle, secret: secret.toString("hex"), ...id, hostKey: hostKey(control).publicHex };
    fs.writeFileSync(need("credential"), JSON.stringify(credential), { mode: 0o600, flag: "wx" });
    control.close();
    return print({ handle, credential: need("credential") });
  }
  if (command !== "serve") throw new Error(USAGE);
  if (v.detach) { // its own session, so closing the UI or its terminal does not end the host
    const child = spawn(process.execPath, [import.meta.filename, ...process.argv.slice(2).filter((a) => a !== "--detach")], { detached: true, stdio: "ignore" });
    child.unref();
    return print({ pid: child.pid });
  }
  const host = await startHost({
    runtimeDir: need("runtime"), ...id,
    open: () => new DriveService({
      metaDir: need("meta"), packDir: need("pack"), bootId: randomBytes(8).toString("hex"), control: new ControlRecord(need("control"), { volumeDirs }),
      floors: { meta: bytes("floor-meta"), pack: bytes("floor-pack") },
      freeBytes: (dir) => { const s = fs.statfsSync(dir); return s.bavail * s.bsize; },
    }),
  });
  print({ role: host.role, endpoint: host.endpoint, ...(host.role === "host" ? { status: host.service.volume.status() } : {}) });
  if (host.role === "client") return;
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { void host.close().then(() => process.exit(0)); });
}
main().catch((e: unknown) => { process.stderr.write(`${e instanceof HostError ? `${e.code}: ${e.reason}` : (e as Error).message}\n`); process.exitCode = 1; });
