// FS probe and FLUSH grade (awai-disk-format.md §4.9, AWAI-4134).
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { HostError } from "./canon.mts";
import { syncDir } from "./durable.mts";

export type Grade = "A" | "B" | "C";
export type Profile = "local-meta" | "portable-usb";
export type Role = "meta" | "pack";

export interface ProbeRecord {
  readonly deviceId: string;
  readonly fsType: string;
  readonly journaled: boolean | "unknown";
  readonly primitive: string;
  readonly checks: Readonly<Record<"entrySurvives" | "renameAtomic" | "over4GiB", "pass" | "fail">>;
  readonly grade: Grade;
  readonly reason: string;
  /** A probe never proves that the medium keeps its FLUSH promise; only a power-cut test can. */
  readonly powerCut: "unknown";
  readonly destructive: false;
  readonly observedAt: string;
}

/** What Node's fsync issues (libuv uv__fs_fsync). A plain fsync on macOS is not listed on purpose. */
export const PRIMITIVES: Readonly<Record<string, string>> = {
  darwin: "F_FULLFSYNC", linux: "fsync", android: "fsync", win32: "FlushFileBuffers",
};
const NETWORK = /^(smbfs|cifs|smb2?|smb3|nfs[0-9]?|afpfs|webdav|davfs|sshfs|fuse\.sshfs|ftp|9p|virtiofs|ncpfs|ceph|glusterfs)$/;
const JOURNALED = new Set(["apfs", "hfs", "ntfs", "ext4", "xfs", "btrfs", "f2fs"]);
const NOT_JOURNALED = new Set(["exfat", "msdos", "vfat", "fat32", "tmpfs"]);
const LINUX_MAGIC: Readonly<Record<number, string>> = {
  0xef53: "ext4", 0x58465342: "xfs", 0x9123683e: "btrfs", 0xf2f52010: "f2fs", 0x01021994: "tmpfs",
  0x2011bab0: "exfat", 0x4d44: "vfat", 0x5346544e: "ntfs", 0x7366746e: "ntfs", 0x6969: "nfs",
  0xff534d42: "cifs", 0xfe534d42: "smb2", 0x517b: "smb", 0x01021997: "9p", 0x794c7630: "overlay", 0x65735546: "fuse",
};

export function detectFsType(dir: string): string {
  const real = fs.realpathSync(dir);
  if (process.platform === "darwin") {
    // `<device> on <mount point> (<type>, …)`; the longest mount point that contains the directory wins.
    let best = { point: "", type: "unknown" };
    const data = `/System/Volumes/Data`;
    for (const line of execFileSync("/sbin/mount", { encoding: "utf8" }).split("\n")) {
      const m = / on (.+) \(([^,)]+)/.exec(line);
      if (!m) continue;
      const point = m[1]! === data ? "/" : m[1]!;
      const inside = real === point || real.startsWith(point.endsWith("/") ? point : `${point}/`);
      if (inside && point.length >= best.point.length) best = { point, type: m[2]!.toLowerCase() };
    }
    return best.type;
  }
  return LINUX_MAGIC[fs.statfsSync(real).type] ?? "unknown";
}

export interface ProbeOptions {
  readonly deviceId: string;
  readonly role: Role;
  readonly profile: Profile;
  readonly fsType?: string;
  /** Test seam: the primitive a (weaker) build would use. */
  readonly primitive?: string;
  readonly now?: () => number;
}

/** Throws for a filesystem that must be refused; otherwise returns the grade with its evidence. */
export function probe(dir: string, options: ProbeOptions): ProbeRecord {
  const fsType = (options.fsType ?? detectFsType(dir)).toLowerCase();
  if (NETWORK.test(fsType)) throw new HostError("stopped", `network filesystem refused: ${fsType}`);
  const journaled = JOURNALED.has(fsType) ? true : NOT_JOURNALED.has(fsType) ? false : "unknown";
  if (options.profile === "portable-usb" && journaled !== true) throw new HostError("stopped", `Portable-USB needs a journaled filesystem, found ${fsType}`);

  const work = path.join(dir, `.awai-probe-${randomBytes(6).toString("hex")}`);
  const attempt = (check: () => boolean): "pass" | "fail" => { try { return check() ? "pass" : "fail"; } catch { return "fail"; } };
  let checks: ProbeRecord["checks"] = { entrySurvives: "fail", renameAtomic: "fail", over4GiB: "fail" };
  try {
    fs.mkdirSync(work);
    const write = (name: string, bytes: string, position = 0) => {
      const fd = fs.openSync(path.join(work, name), "w");
      try { fs.writeSync(fd, bytes, position); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    };
    checks = {
      entrySurvives: attempt(() => { write("entry", "one"); syncDir(work); return fs.readdirSync(work).includes("entry") && fs.readFileSync(path.join(work, "entry"), "utf8") === "one"; }),
      renameAtomic: attempt(() => {
        write("next", "two"); fs.renameSync(path.join(work, "next"), path.join(work, "entry")); syncDir(work);
        return fs.readFileSync(path.join(work, "entry"), "utf8") === "two" && !fs.existsSync(path.join(work, "next"));
      }),
      over4GiB: attempt(() => { // sparse: allocates one filesystem block
        const at = 4 * 1024 ** 3 + 1;
        const fd = fs.openSync(path.join(work, "large"), "w+");
        try {
          fs.writeSync(fd, "end", at); fs.fsyncSync(fd);
          const back = Buffer.alloc(3);
          return fs.readSync(fd, back, 0, 3, at) === 3 && back.toString() === "end" && fs.fstatSync(fd).size === at + 3;
        } finally { fs.closeSync(fd); }
      }),
    };
  } catch { /* an unwritable device keeps the failed checks */ } finally { fs.rmSync(work, { recursive: true, force: true }); }

  const primitive = options.primitive ?? PRIMITIVES[process.platform] ?? "unknown";
  let grade: Grade = "A";
  let reason = "strongest primitive, journaled, all checks pass";
  if (Object.values(checks).includes("fail")) [grade, reason] = ["C", `check failed: ${Object.entries(checks).filter(([, v]) => v === "fail").map(([k]) => k).join(", ")}`];
  else if (primitive !== PRIMITIVES[process.platform]) [grade, reason] = ["C", `weaker sync primitive: ${primitive}`];
  else if (options.role === "meta" && journaled !== true) [grade, reason] = ["C", `metadata needs a journaled filesystem, found ${fsType}`];
  else if (journaled !== true) [grade, reason] = ["B", `not known to be journaled: ${fsType}`];
  return {
    deviceId: options.deviceId, fsType, journaled, primitive, checks, grade, reason,
    powerCut: "unknown", destructive: false, observedAt: new Date((options.now ?? Date.now)()).toISOString(),
  };
}

export const worstGrade = (grades: readonly Grade[]): Grade => grades.includes("C") ? "C" : grades.includes("B") ? "B" : "A";
