# awai-graph-v1 in Kotoba (AWAI-4403)

One Kotoba program that saves, reads, lists, restores and searches awai-graph-v1 drives, built by Amu for macOS on
ARM64. The `.cljc` implementation is the reference it is compared with; neither falls back to the other.

```
AMU=<a kotoba-lang/amu checkout> OUT=awaifs node native/build.mts
node node_modules/nbb/cli.js -cp src native/compare.cljs awaifs <empty directory>

awaifs save     DRIVE KEY OPERATIONS TIME     awaifs list    DRIVE KEY
awaifs save-dir DRIVE KEY DIRECTORY TIME      awaifs cat     DRIVE KEY PATH
awaifs restore  DRIVE KEY NEW-DIRECTORY       awaifs hash    DRIVE KEY PATH
awaifs verify   DRIVE KEY
awaifs compact  DISK KEY [KEEP]                 reclaim freed space on an awai-disk-1 disk (default KEEP=1)
awaifs search   DRIVE KEY LIMIT DIR AFTER TAG... [-- TAG...]
awaifs find     DRIVE KEY TEXT                  the paths that hold it
awaifs links    DRIVE KEY PATH out|in|both STEPS   what can be reached from a file, and in how many steps
awaifs grep     DRIVE KEY names|lines TEXT      the files that hold it, or PATH:NUMBER:LINE; a plain text, not a pattern
awaifs sql      DRIVE KEY QUERY                 read-only Ontology SQL over File, Tag, and Link (JSON output)
awaifs serve    DRIVE KEY SOCKET                stays, and answers `ask` from memory, until `ask SOCKET stop`
awaifs ask      SOCKET COMMAND ...              list, cat, hash, search, find, links, grep, sql, session, read-session or stop, without DRIVE and KEY
awaifs fsmonitor SOCKET VERSION TOKEN [PREFIX]  Git core.fsmonitor v2 hook client for `native/mount.mts`
node native/mount.mts AWAIFS DRIVE KEY MOUNTPOINT [--fsmonitor-socket SOCK] [--serve-socket SOCK]
```

KEY is a file of 32 bytes. OPERATIONS is described at `read-ops`. A save prints its number and commit only once it is
durable; every failure exits with a status other than 0. `AWAI_THREADS` (default 8) sets how many processes seal and open.

**Staying.** `serve` decrypts the newest commit's names, tags and texts into memory, and writes none of it to a disk itself; macOS may
swap it out, encrypted. It sees each later save before it answers. `ask SOCKET session` keeps a forked read-only SQL session open
(reading NUL-terminated queries on stdin and writing one JSON line per query on stdout, refreshing on newer saves); `osdk/query.mts`
uses it to serve both read-only Ontology SQL and Ayatori Datalog over `File`, `Tag`, and `Link` from the same saved record.
`ask SOCKET read-session` keeps a persistent read-only file-content session open (reading NUL-terminated paths on stdin and streaming
`<int64 length><bytes>` from the resident cache or verified disk reads). Up to `AWAI_CACHE_MIB` (default 512) of text is kept; the
rest is read again when asked. Only the same user can reach its socket, and whoever can may read everything. It exits 70 to
an asker if an answer broke off.

**Folder mount and Git `fsmonitor` (AWAI-4420).** `native/mount.mts` mounts an encrypted folder or `awai-disk-1` drive as an ordinary
folder via an unprivileged loopback NFSv3 server on `127.0.0.1` (no `sudo`, kernel extensions, Finder registration, or GUI prompts;
requires Node 24+). Ordinary programs can read, write, edit, truncate, `chmod`/`utimes`, rename, hardlink, `mkdir`/`rmdir`, remove,
and run `git` in place. Durable writes (`fsync` / `COMMIT` / `O_SYNC` / synchronous metadata updates) call `awaifs save` and only
return `OK` once the encrypted commit is durable on disk; failed commits (full disk, killed save, or underlying pack/head/disk
corruption) fail closed with `ENOSPC`/`EIO`. When mounted with `--serve-socket SOCK`, `awaifs ask SOCK find|grep|sql` queries the
same mounted drive directly from memory. For fast `git status` inside the mounted folder without scanning the tree, configure:

```
git config core.fsmonitor "'/path/to/awaifs' fsmonitor '/path/to/fsmonitor.sock'"
git config core.fsmonitorHookVersion 2
git config fsmonitor.allowRemote true
git config core.untrackedCache true
```

Send `SIGTERM` / `SIGINT` to `native/mount.mts` to unmount cleanly (`umount`). Symbolic links and extended attributes remain
unsupported (macOS AppleDouble `._*` sidecars are refused); empty directories exist in memory during a mount session and are not
stored in `awai-graph-v1`.

**What it may do.** It is built with Amu's `amu-program-metal` profile (amu ADR 0405), which lets a program call any
function of macOS. So it can do whatever its user can: Amu does not hold it to some files, and it is not only file access
that is open. Jun lifted Amu's restriction for F7 on 2026-12-11. Amu's default, which allows none of it, is unchanged.

**What it relies on.** macOS's files, `CCHmac` and `CC_SHA256`, SQLite and Unicode normalisation. AES-256-GCM comes from
macOS's `ccgcm_*` functions, which Apple does not document, so a macOS update could break it. Zstandard is written in
Kotoba, as macOS has none; no C library is added.

**Same results.** Without compression, both implementations make the same commit, byte for byte. Compressed chunks may
differ, since each has its own Zstandard writer; each reads the other's.

**Before trusting it with files.** A security review on 2026-12-11, by a separate AI agent and not an outside auditor, found
two ways a save could report success and not be readable; both are fixed. What remains true:

- It is fit for a second copy that is checked with `verify` after each save. It is not fit for the only copy.
- A restore goes past damage: it names each file it could not restore, leaves none in part, and exits with an error.
- A file counts as unchanged when its size, time (milliseconds) and mode are as saved. `AWAI_ALL=1` reads every file, and
  stores again any of their blocks that are damaged.
- `save-dir` refuses to save that most files are gone, unless `--remove` follows TIME.
- Nothing shows that newer commits were taken away. `AWAI_MIN_SEQUENCE=N` refuses a drive older than commit N.
- Use one key per drive: a key does not say which drive it is for.
- Do not let a sync service merge one drive written on two machines: their packs and heads would share names.
- Symbolic links, empty directories and extended attributes are not saved. A directory containing its own drive saves it too.
- `save-dir` goes past a file or directory that cannot be read, or a file that changes while it is read: it names it, keeps
  what was saved of it before, saves the rest, and exits with 3.
- A killed save leaves a `.pending-` file that nothing removes. One that fails, as on a full disk, removes its own.
- A drive needs a file system with hard links: APFS or HFS+, not exFAT.
- If the start of a pack is damaged, only `restore` and `verify` still work: restore, then start a new drive.
- Where a disk cannot be read, the files there are lost and named. If the list of files is there, the whole commit is lost:
  nothing is stored twice.
- `AWAI_SEQUENCE=N` reads commit N instead of the newest, for when the newest is damaged.
- Damage to the list of files, rather than to their contents, is not repaired by saving again.

**Trial, 2026-12-11.** A 178 MB folder of 2,303 made-up and open source files was saved, edited, and saved again after 15
attempts at killing a save. Every restore matched its source in content, mode and time, and the first commit was still
readable at the end of the edits.

**Faults, 2026-12-11.** On disk images with HFS+ and APFS, 16 saves that filled the disk failed, said so and left nothing
behind; the commit before them verified, and restored exactly. With read errors at 200 places in a 12 MB pack, made by
failing `pread`, a restore lost one file (182 times) or two (18), always named, and gave no wrong bytes; an error at the
end of the pack, where the list of files is, lost everything and said so. Power cuts were simulated at every step
of six saves: what was not yet synced was kept, lost or torn at random. In 3,328 such states the newest acknowledged
commit, or the one being saved, verified and restored exactly, and the next save worked; with the syncs taken out, most
failed. Not tried: cutting the power for real, and a real failing disk.

**Reusing freed space on `awai-disk-1` (AWAI-4421).** `awaifs compact DISK KEY [KEEP]` (and automatic space reuse during
`save` / `save-dir`, controlled by `AWAI_KEEP`, default `1`) reclaims unreferenced blocks and expired commits on an
`awai-disk-1` disk using power-loss-safe journaled compaction while keeping the at-rest format 100% compatible with
older `awaifs` binaries (`olderProgramsRead: yes`). See `native/DISK-RECLAIM.md` for the complete retention, compaction,
crash-recovery, and compatibility design.

**Not here.** History and differences between commits, folder-drive space reclamation, and the Finder service stay in `.cljc`. Not used
by any product. A fourth review read all but the last small changes.
