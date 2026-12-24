// Durable file primitives and the process lock.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HostError } from "./canon.mts";

export function syncDir(dir: string): void {
  if (process.platform === "win32") return; // no directory handles to flush; FlushFileBuffers covers the file
  const fd = fs.openSync(dir, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

/** temp -> fsync -> rename -> directory fsync. A reader sees the old bytes or the new ones. */
export function replaceFile(file: string, bytes: Uint8Array, mode = 0o600): void {
  const temp = `${file}.tmp`;
  const fd = fs.openSync(temp, "w", mode);
  try { fs.writeSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temp, file);
  syncDir(path.dirname(file));
}

export const readIfPresent = (file: string): Buffer | undefined => {
  try { return fs.readFileSync(file); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
};

/**
 * An exclusive lock that the kernel drops when the process dies, so a lock that cannot be taken
 * always belongs to a live process and no code path "steals" one. Node has no flock(); SQLite's
 * exclusive transaction takes the same class of OS lock (fcntl on POSIX, LockFileEx on Windows).
 */
export class ProcessLock {
  readonly #db: DatabaseSync;
  private constructor(db: DatabaseSync) { this.#db = db; }
  static tryAcquire(file: string): ProcessLock | undefined {
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE");
      return new ProcessLock(db);
    } catch (e) {
      db.close();
      if (/locked|busy/i.test((e as Error).message)) return undefined;
      throw new HostError("internal-error", `lock ${path.basename(file)}: ${(e as Error).message}`);
    }
  }
  release(): void { if (this.#db.isOpen) this.#db.close(); }
}
