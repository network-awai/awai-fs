// Keeps a directory out of OS backup and search indexes (AWAI-4139, awai-disk-format.md §18.3 #17).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface BackupExclusion {
  readonly platform: string;
  readonly applied: readonly string[];
  readonly failed: readonly string[];
  /** A backup that was taken without quiescing the volume is never treated as consistent. */
  readonly unquiescedBackup: "inconsistent";
  readonly limits: readonly string[];
}

const CACHEDIR_TAG = "Signature: 8a477f597d28d172789f06886806bc55\n# Excluded from backup: Awai volume or control record.\n";

export function excludeFromBackup(dir: string, platform: string = process.platform, run: (file: string, args: readonly string[]) => string = (file, args) => execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })): BackupExclusion {
  const applied: string[] = [];
  const failed: string[] = [];
  const step = (name: string, work: () => void) => { try { work(); applied.push(name); } catch (e) { failed.push(`${name}: ${(e as Error).message.split("\n")[0]}`); } };
  const mark = (name: string, body: string) => { const f = path.join(dir, name); if (!fs.existsSync(f)) fs.writeFileSync(f, body); };
  step("CACHEDIR.TAG", () => mark("CACHEDIR.TAG", CACHEDIR_TAG));
  if (platform === "darwin") {
    step("Time Machine exclusion", () => {
      const excluded = () => run("/usr/bin/tmutil", ["isexcluded", dir]).includes("[Excluded]");
      if (excluded()) return; // adding again can wait many seconds for the backup service
      run("/usr/bin/tmutil", ["addexclusion", dir]);
      if (!excluded()) throw new Error("not reported as excluded");
    });
    step("Spotlight marker", () => mark(".metadata_never_index", ""));
  } else if (platform === "win32") {
    step("not content indexed", () => { run("attrib.exe", ["+I", dir, "/S", "/D"]); });
    // The only key VSS reads is machine-wide. Without administrator rights this fails and is reported.
    step("FilesNotToBackup", () => { run("reg.exe", ["add", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\BackupRestore\\FilesNotToBackup", "/v", `AwaiDrive ${path.basename(dir)}`, "/t", "REG_MULTI_SZ", "/d", `${dir}\\* /s`, "/f"]); });
  } else if (platform === "android") step("MediaStore marker", () => mark(".nomedia", ""));
  const limits: Readonly<Record<string, readonly string[]>> = {
    darwin: ["Spotlight reads the marker at the root of a mounted device; third-party backup tools may ignore both"],
    win32: ["FilesNotToBackup is machine-wide and needs an administrator; not exercised on Windows yet"],
    android: ["the app manifest must set allowBackup=false, fullBackupContent=false and dataExtractionRules"],
    linux: ["there is no system-wide backup or index; only tools that honour CACHEDIR.TAG skip the directory"],
  };
  return { platform, applied, failed, unquiescedBackup: "inconsistent", limits: limits[platform] ?? ["unknown platform"] };
}
