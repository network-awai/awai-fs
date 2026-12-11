# awai-graph-v1 in Kotoba (AWAI-4403)

One Kotoba program that saves, reads, lists, restores and searches awai-graph-v1 drives, built by Amu for macOS on
ARM64. The `.cljc` implementation is the reference it is compared with; neither falls back to the other.

```
AMU=<a kotoba-lang/amu checkout> OUT=awaifs native/build.sh
node node_modules/nbb/cli.js -cp src native/compare.cljs awaifs <empty directory>

awaifs save     DRIVE KEY OPERATIONS TIME     awaifs list    DRIVE KEY
awaifs save-dir DRIVE KEY DIRECTORY TIME      awaifs cat     DRIVE KEY PATH
awaifs restore  DRIVE KEY NEW-DIRECTORY       awaifs hash    DRIVE KEY PATH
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

**Not here.** Reclaiming space, history and differences between commits, and the Finder service stay in `.cljc`. Not used
by any product, and not independently reviewed.
