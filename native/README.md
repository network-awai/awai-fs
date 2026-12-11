# awai-graph-v1 in Kotoba (AWAI-4403)

One Kotoba program that saves, reads, lists, restores and searches awai-graph-v1 drives, built by Amu for macOS on
ARM64. The `.cljc` implementation is the reference it is compared with; neither falls back to the other.

```
AMU=<a kotoba-lang/amu checkout> OUT=awaifs native/build.sh
node node_modules/nbb/cli.js -cp src native/compare.cljs awaifs <empty directory>

awaifs save     DRIVE KEY OPERATIONS TIME     awaifs list    DRIVE KEY
awaifs save-dir DRIVE KEY DIRECTORY TIME      awaifs cat     DRIVE KEY PATH
awaifs restore  DRIVE KEY NEW-DIRECTORY       awaifs hash    DRIVE KEY PATH
awaifs verify   DRIVE KEY
awaifs search   DRIVE KEY LIMIT DIR AFTER TAG... [-- TAG...]
```

KEY is a file of 32 bytes. OPERATIONS is described at `read-ops`. A save prints its number and commit only once it is
durable; every failure exits with a status other than 0. `AWAI_THREADS` (default 6) sets how many processes seal and open.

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
- One file that cannot be read, or that changes while it is read, stops the save and is named.
- A killed save leaves a `.pending-` file that nothing removes.
- `AWAI_SEQUENCE=N` reads commit N instead of the newest, for when the newest is damaged.
- Damage to the list of files, rather than to their contents, is not repaired by saving again.

**Trial, 2026-12-11.** A 178 MB folder of 2,303 made-up and open source files was saved, edited, and saved again after 15
attempts at killing a save. Every restore matched its source in content, mode and time, and the first commit was still
readable at the end of the edits.

**Not here.** Reclaiming space, history and differences between commits, and the Finder service stay in `.cljc`. Not used
by any product, and not independently reviewed.
